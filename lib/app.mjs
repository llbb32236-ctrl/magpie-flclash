// The controller: owns plugin state, mihomo lifecycle and Magpie takeover.
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import net from 'node:net'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { magpieConfigDir, DATA_DIR_NAME, DEFAULT_SETTINGS, appearanceSettings, readJson, writeJson, loadState, saveState, privateDirectory, writePrivate, secureExistingFile } from './state.mjs'
import { publicEndpoint, scrub, openCoreLog, readLogTail } from './diagnostics.mjs'
import { approvedOrigins } from './targets.mjs'
import { quotaSummary, setTotal } from './quota.mjs'
import { groupCatalog, makeGroup, withGroups, updateSelection } from './groups.mjs'
import { FailureWatch } from './failover.mjs'
import { buildMihomoConfig, buildListeners, validateResources } from './config.mjs'
import { ensureCoreBinary, spawnMihomo, waitForCore, pidAlive, terminatePid } from './core.mjs'
import { apiRequest, mihomoVersion, summarizeProxies, defaultPolicy, summarizeConnections, isNotice } from './api.mjs'
import { takeOverSettings, restoreSettings, setProviderProxy, restoreProviderProxy, readProvidersFile } from './magpie.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const PACKAGE_DIR = path.resolve(HERE, '..')
const PLUGIN_VERSION = readJson(path.join(PACKAGE_DIR, 'package.json'), {}).version

// Geo databases shipped with the plugin (copied next to mihomo's cache on
// first start so a fresh install never has to download them to connect).
const GEO_FILES = ['GeoSite.dat', 'geoip.metadb', 'GeoIP.dat', 'ASN.mmdb']

function portAvailable(port) {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.once('error', () => resolve(false))
    server.once('listening', () => server.close(() => resolve(true)))
    server.listen(port, '127.0.0.1')
  })
}

function cleanName(value) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 80) : ''
}

function profileDetails(parsed) {
  const proxies = Array.isArray(parsed.data.proxies) ? parsed.data.proxies : []
  const names = new Set(proxies.map(proxy => proxy.name))
  const notices = [...names].filter(isNotice)
  return { notices, proxyCount: names.size - notices.length, groupCount: parsed.groupCount }
}

export class ProxyCenterHost {
  constructor(options = {}) {
    this.options = { ...options }
    this.base = options.configDir || magpieConfigDir()
    this.dataDir = options.dataDir || path.join(this.base, DATA_DIR_NAME)
    this.coreInfoPath = path.join(this.dataDir, 'core-info.json')
    this.runtimeDir = path.join(this.dataDir, 'runtime')
    this.configPath = path.join(this.runtimeDir, 'config.yaml')
    this.profilesDir = path.join(this.dataDir, 'profiles')
    this.settingsPath = path.join(this.base, 'settings.json')
    this.state = loadState(this.dataDir, { strict: true })
    this.state.settings.corePath = ''
    delete this.state.settings.coreSha256
    this.trustedOrigins = []
    this.core = {
      child: null, getStderrTail: null, pid: null, mixedPort: null, controllerPort: null,
      version: null, running: false, ready: false, starting: false, startedAt: 0, readyPromise: null,
      logStream: null, knownNames: null, cancelled: false, ruleTarget: null,
    }
    this.lastError = ''
    this.logLines = []
    this.disposed = false
    this.preparing = false
    this.generation = 0
    this.stopping = null
    this.failureWatch = new FailureWatch()
    this.providerIndex = null
  }

  settings() {
    return { ...DEFAULT_SETTINGS, ...this.state.settings }
  }

  save() {
    saveState(this.dataDir, this.state)
  }

  log(message) {
    const line = '[proxy-center] ' + scrub(message)
    try { console.log(line) } catch {}
    this.logLines.push(`${new Date().toISOString()} ${line}`)
    if (this.logLines.length > 500) this.logLines.splice(0, this.logLines.length - 500)
  }

  /** Merge the Magpie plugin options (package.json defaults + user's) into settings. */
  applyOptions(options = {}) {
    if (!options || typeof options !== 'object') return
    this.coreSha256 = typeof options.coreSha256 === 'string' ? options.coreSha256.trim() : ''
    this.trustedOrigins = approvedOrigins(options.trustedSubscriptionOrigins)
    const next = { ...this.state.settings }
    let changed = false
    for (const key of ['autoStart', 'takeOverMagpie']) {
      if (typeof options[key] === 'boolean') { next[key] = options[key]; changed = true }
    }
    if (typeof options.mode === 'string' && ['rule', 'global', 'direct'].includes(options.mode)) {
      next.mode = options.mode; changed = true
    }
    if (typeof options.delayTestUrl === 'string' && /^https?:\/\//.test(options.delayTestUrl)) {
      next.delayTestUrl = options.delayTestUrl; changed = true
    }
    for (const key of ['mixedPort', 'controllerPort']) {
      const port = Number(options[key])
      if (Number.isInteger(port) && port >= 1024 && port < 65536) { next[key] = port; changed = true }
    }
    if (typeof options.corePath === 'string') { next.corePath = options.corePath.trim(); changed = true }
    if (changed && JSON.stringify(next) !== JSON.stringify(this.state.settings)) {
      this.state.settings = next
      this.save()
    }
  }

  /** Copy bundled geo databases into the mihomo home dir when missing or stale. */
  async copyGeoData() {
    for (const name of GEO_FILES) {
      const from = path.join(PACKAGE_DIR, 'data', name)
      const to = path.join(this.dataDir, name)
      try {
        const src = await fsp.stat(from)
        let dst = null
        try { dst = await fsp.stat(to) } catch {}
        if (dst && dst.size === src.size) continue
        await fsp.copyFile(from, to)
        this.log(`geo data ready: ${name} (${(src.size / 1048576).toFixed(1)} MB)`)
      } catch {
        // Not shipped (or unreadable): mihomo downloads what its rules need.
      }
    }
  }

  async init(options = {}) {
    privateDirectory(this.dataDir)
    privateDirectory(this.runtimeDir)
    privateDirectory(this.profilesDir)
    for (const file of [this.coreInfoPath, this.configPath, path.join(this.runtimeDir, 'core.log'), path.join(this.runtimeDir, 'core.log.1')]) {
      secureExistingFile(file)
    }
    this.applyOptions(options)
    const pending = this.state.proxyBackup || Object.keys(this.state.providerBackup).length
    if (pending && !pidAlive(readJson(this.coreInfoPath, null)?.pid)) {
      if (this.state.proxyBackup) this.restoreMagpieProxy()
      this.restoreProviderProxies()
    }
    this.save()
    this.preparing = true
    try { await this.copyGeoData() } finally { this.preparing = false }
    if (this.disposed || this.core.cancelled) return
    if (this.settings().autoStart && this.state.activeProfileId) {
      try {
        await this.ensureRunning()
      } catch (error) {
        this.lastError = String(error?.message || error)
        this.log(`auto start failed: ${this.lastError}`)
      }
    }
  }

  // ── profiles ────────────────────────────────────────────────────────────
  profilePath(profile) {
    if (!profile || typeof profile.id !== 'string' || !/^[\w-]{1,128}$/.test(profile.id)) throw new Error('配置编号无效')
    return path.join(this.profilesDir, `${profile.id}.yaml`)
  }

  activeProfile() {
    return this.state.profiles.find((p) => p.id === this.state.activeProfileId) || null
  }

  publicProfile(p, notices = []) {
    let url = null
    if (p.url) {
      try { url = new URL(p.url).origin } catch {}
    }
    return {
      id: p.id, name: p.name, type: p.type, url,
      quota: quotaSummary(p, notices),
      notices: Array.isArray(p.notices) ? p.notices : [],
      createdAt: p.createdAt ?? null, updatedAt: p.updatedAt ?? null,
      proxyCount: p.proxyCount ?? 0, groupCount: p.groupCount ?? 0,
      active: p.id === this.state.activeProfileId,
    }
  }

  async readProfileText(profile) {
    try {
      const file = this.profilePath(profile)
      if (!secureExistingFile(file)) throw new Error('配置文件不存在')
      return await fsp.readFile(file, 'utf8')
    } catch {
      throw new Error('读取订阅文件失败')
    }
  }

  /**
   * Start the core without holding up the page's RPC (a first run may have to
   * download the mihomo binary, which can take minutes). Failures land in
   * lastError instead, where the page shows them in its banner.
   */
  autoStartQuietly() {
    if (!this.settings().autoStart || !this.state.activeProfileId) return
    const started = this.core.starting && this.core.readyPromise
      ? this.core.readyPromise
      : this.ensureRunning()
    started.catch((error) => {
      if (this.core.cancelled) return
      this.lastError = String(error?.message || error)
    })
  }

  /** Reload (stop + start) in the background so the page never waits on it. */
  reloadQuietly() {
    this.reload().catch((error) => {
      if (this.core.cancelled) return
      this.lastError = String(error?.message || error)
      this.log(`reload failed: ${this.lastError}`)
    })
  }

  async addProfile(input = {}) {
    const { analyzeProfile, fetchSubscription } = await import('./subscription.mjs')
    const url = typeof input.url === 'string' ? input.url.trim() : ''
    const content = typeof input.content === 'string' ? input.content.trim() : ''
    if (!url && !content) throw new Error('请填写订阅链接或粘贴 YAML 配置')
    let text = content
    let type = 'file'
    let sourceUrl = null
    let userInfo = null
    if (url) {
      text = await fetchSubscription(url, { trustedOrigins: this.trustedOrigins, onInfo: info => { userInfo = info } })
      type = 'url'
      sourceUrl = url
    }
    const parsed = analyzeProfile(text)
    validateResources(parsed.data, this.trustedOrigins)
    const profile = {
      id: crypto.randomUUID(),
      name: cleanName(input.name) || (sourceUrl ? new URL(sourceUrl).hostname : `配置 ${this.state.profiles.length + 1}`),
      type, url: sourceUrl, userInfo,
      createdAt: Date.now(), updatedAt: Date.now(),
      ...profileDetails(parsed),
    }
    writePrivate(this.profilePath(profile), text)
    this.state.profiles.push(profile)
    this.state.activeProfileId = profile.id
    this.save()
    if (this.core.running || this.core.starting) {
      this.reloadQuietly()
    } else {
      this.autoStartQuietly()
    }
    return { profile: this.publicProfile(profile), activeId: this.state.activeProfileId }
  }

  async updateProfile(input = {}) {
    const { analyzeProfile, fetchSubscription } = await import('./subscription.mjs')
    const profile = this.state.profiles.find((p) => p.id === input.id)
    if (!profile) throw new Error('配置不存在')
    let text
    let userInfo = null
    if (typeof input.content === 'string' && input.content.trim()) text = input.content.trim()
    else if (profile.type === 'url' && profile.url) {
      text = await fetchSubscription(profile.url, { trustedOrigins: this.trustedOrigins, onInfo: info => { userInfo = info } })
    }
    else throw new Error('没有可更新的内容')
    const parsed = analyzeProfile(text)
    validateResources(parsed.data, this.trustedOrigins)
    if (profile.customGroups?.length) {
      const names = new Set((Array.isArray(parsed.data['proxy-groups']) ? parsed.data['proxy-groups'] : [])
        .map(group => group?.name).filter(name => typeof name === 'string'))
      const clash = profile.customGroups.find(group => names.has(group.name))
      if (clash) throw new Error('更新前请先修改冲突的自建策略组：' + clash.name)
    }
    const previous = await this.readProfileText(profile).catch(() => null)
    const changed = previous !== text
    if (changed) writePrivate(this.profilePath(profile), text)
    profile.userInfo = userInfo
    profile.updatedAt = Date.now()
    Object.assign(profile, profileDetails(parsed))
    if (typeof input.name === 'string' && input.name.trim()) profile.name = cleanName(input.name)
    this.save()
    if (changed && profile.id === this.state.activeProfileId && (this.core.running || this.core.starting)) {
      this.reloadQuietly()
    }
    return { profile: this.publicProfile(profile) }
  }

  /** Store the plan size by hand when the subscription does not report one. */
  updateQuota({ id, totalGB } = {}) {
    const profile = this.state.profiles.find(item => item.id === id)
    if (!profile) throw new Error('配置不存在')
    setTotal(profile, totalGB)
    this.save()
    return this.publicProfile(profile).quota
  }

  async deleteProfile(input = {}) {
    const index = this.state.profiles.findIndex((p) => p.id === input.id)
    if (index < 0) throw new Error('配置不存在')
    const profile = this.state.profiles[index]
    if (this.state.activeProfileId === profile.id) {
      await this.stopCore()
      this.state.activeProfileId = null
    }
    const file = this.profilePath(profile)
    if (secureExistingFile(file)) fs.unlinkSync(file)
    this.state.profiles = this.state.profiles.filter(item => item.id !== profile.id)
    this.save()
    return { activeId: this.state.activeProfileId }
  }

  async activateProfile(input = {}) {
    const profile = this.state.profiles.find((p) => p.id === input.id)
    if (!profile) throw new Error('配置不存在')
    this.state.activeProfileId = profile.id
    this.save()
    if (this.core.running || this.core.starting) {
      this.reloadQuietly()
    } else {
      this.autoStartQuietly()
    }
    return { activeId: this.state.activeProfileId }
  }

  async readProfile(input = {}) {
    const profile = this.state.profiles.find((p) => p.id === input.id)
    if (!profile) throw new Error('配置不存在')
    return { profile: this.publicProfile(profile), content: await this.readProfileText(profile) }
  }

  // ── mihomo core ─────────────────────────────────────────────────────────
  async chooseFreePort(preferred, avoid = new Set()) {
    for (let offset = 0; offset < 80 && preferred + offset <= 65535; offset += 1) {
      const port = preferred + offset
      if (avoid.has(port)) continue
      if (await portAvailable(port)) return port
    }
    throw new Error(`找不到空闲端口（从 ${preferred} 开始）`)
  }

  /** Proxy and group names a profile defines (used to validate provider routes). */
  profileNameSet(data) {
    const names = new Set()
    for (const proxy of Array.isArray(data?.proxies) ? data.proxies : []) {
      if (typeof proxy?.name === 'string' && proxy.name) names.add(proxy.name)
    }
    for (const group of Array.isArray(data?.['proxy-groups']) ? data['proxy-groups'] : []) {
      if (typeof group?.name === 'string' && group.name) names.add(group.name)
    }
    return names
  }

  /** Names a profile adds on top of its own (its own strategy groups). */
  customGroupNames(profile) {
    return new Set((profile?.customGroups || []).map(group => group?.name).filter(name => typeof name === 'string' && name))
  }

  /**
   * Add the profile's own strategy groups to a runtime config. A name clash
   * with the subscription must not take the core down, so the base config
   * stays in place and the reason is shown in the page banner.
   */
  applyCustomGroups(config, customGroups) {
    if (!customGroups?.length) return config
    try {
      return withGroups(config, customGroups, this.settings().delayTestUrl)
    } catch (error) {
      this.lastError = '自建策略组未生效：' + String(error?.message || error)
      this.log(this.lastError)
      return config
    }
  }

  async liveCore(record) {
    if (!record || record.secret !== this.state.secret || record.pid === process.pid || record.pid <= 1 || !pidAlive(record.pid)) return null
    if (![record.controllerPort, record.mixedPort].every(port => Number.isInteger(port) && port >= 1024 && port <= 65535)) return null
    if (process.platform === 'linux') {
      try {
        const command = await fsp.readFile('/proc/' + record.pid + '/cmdline', 'utf8')
        const args = command.split('\0')
        if (args[1] !== '-d' || args[2] !== this.dataDir || args[3] !== '-f' || args[4] !== this.configPath) return null
      } catch { return null }
    }
    const version = await mihomoVersion(record.controllerPort, this.state.secret, 1200)
    if (!version) return null
    const config = await apiRequest(record.controllerPort, this.state.secret, 'GET', '/configs', undefined, 1200).catch(() => null)
    return config?.['mixed-port'] === record.mixedPort ? version : null
  }

  async ensureRunning() {
    if (this.stopping) await this.stopping
    if (this.disposed) throw new Error('插件正在退出')
    if (this.core.starting && this.core.readyPromise) return await this.core.readyPromise
    if (this.core.running && this.core.ready && this.core.pid && pidAlive(this.core.pid)) {
      await this.syncProxy()
      return await this.status()
    }
    const profile = this.activeProfile()
    if (!profile) throw new Error('还没有配置：请先在“配置”里添加订阅或粘贴 YAML')
    this.core.starting = true
    this.core.cancelled = false
    this.core.ruleTarget = null
    this.lastError = ''
    const attempt = ++this.generation
    const ensureCurrent = () => {
      if (attempt !== this.generation || this.disposed) throw new Error('启动已取消')
    }
    this.core.readyPromise = (async () => {
      try {
        const { analyzeProfile } = await import('./subscription.mjs')
        const shared = readJson(this.coreInfoPath, null)
        ensureCurrent()
        if (shared && pidAlive(shared.pid)) {
          const version = await this.liveCore(shared)
          ensureCurrent()
          if (version) {
            this.core.pid = shared.pid
            this.core.mixedPort = shared.mixedPort
            this.core.controllerPort = shared.controllerPort
            this.core.version = version
            this.core.running = true
            this.core.ready = true
            this.core.startedAt = shared.startedAt || 0
            this.core.child = null
            try {
              const text = await this.readProfileText(profile)
              ensureCurrent()
              const source = analyzeProfile(text).data
              this.core.knownNames = this.profileNameSet(source)
              for (const name of this.customGroupNames(profile)) this.core.knownNames.add(name)
              this.core.ruleTarget = defaultPolicy(this.applyCustomGroups(source, profile.customGroups))
            } catch {
              this.core.knownNames = null
            }
            ensureCurrent()
            await this.reapplySelection()
            ensureCurrent()
            this.reapplyProviders()
            this.watchFailures()
            await this.syncProxy()
            this.log(`attached to existing core pid=${shared.pid} mixed=${shared.mixedPort}`)
            return await this.status()
          }
        }

        const settings = this.settings()
        const text = await this.readProfileText(profile)
        ensureCurrent()
        const parsed = analyzeProfile(text)
        this.core.knownNames = this.profileNameSet(parsed.data)
        for (const name of this.customGroupNames(profile)) this.core.knownNames.add(name)
        const secret = this.state.secret
        const mixedPort = await this.chooseFreePort(Number(settings.mixedPort) || 18090)
        const controllerPort = await this.chooseFreePort(Number(settings.controllerPort) || 18091, new Set([mixedPort]))
        ensureCurrent()

        const binary = await ensureCoreBinary({
          packageDir: PACKAGE_DIR, dataDir: this.dataDir, settings: { ...settings, coreSha256: this.coreSha256 },
          log: (line) => this.log(line),
        })
        ensureCurrent()
        const listeners = buildListeners(this.state.providerRoutes, this.core.knownNames)
        const base = buildMihomoConfig(parsed.data, { mode: settings.mode, mixedPort, controllerPort, secret, listeners, trustedOrigins: this.trustedOrigins })
        const config = this.applyCustomGroups(base, profile.customGroups)
        this.core.ruleTarget = defaultPolicy(config)
        const configPath = this.configPath
        writePrivate(configPath, JSON.stringify(config))

        const logPath = path.join(this.runtimeDir, 'core.log')
        const stream = openCoreLog(logPath)
        stream.write(new Date().toISOString() + ' [proxy-center] starting core mixed=' + mixedPort + ' controller=' + controllerPort + '\n')
        this.core.logStream = stream

        const { child, getStderrTail } = spawnMihomo({
          binary, dataDir: this.dataDir, configPath,
          onLog: (rawLine) => {
            const line = scrub(rawLine)
            try { stream.write(`${line}\n`) } catch {}
            this.logLines.push(line)
            if (this.logLines.length > 500) this.logLines.splice(0, this.logLines.length - 500)
          },
          onExit: (code, signal) => {
            if (this.core.child === child) this.handleCoreExit(code, signal)
          },
        })
        this.core.child = child
        this.core.getStderrTail = getStderrTail
        this.core.pid = child.pid
        this.core.mixedPort = mixedPort
        this.core.controllerPort = controllerPort
        this.core.running = true
        this.core.ready = false

        const version = await waitForCore({
          controllerPort, mixedPort, secret, child, getStderrTail,
          groupName: config['proxy-groups']?.[0]?.name,
          routePorts: listeners.map(listener => listener.port),
        })
        ensureCurrent()
        if (this.core.child !== child || !pidAlive(child.pid)) throw new Error('mihomo 已退出')
        this.core.version = version
        this.core.ready = true
        this.core.startedAt = Date.now()
        writeJson(this.coreInfoPath, { pid: child.pid, mixedPort, controllerPort, secret, startedAt: this.core.startedAt })
        try { writePrivate(path.join(this.dataDir, 'core.pid'), String(child.pid)) } catch {}

        await this.reapplySelection()
        ensureCurrent()
        this.reapplyProviders()
        this.watchFailures()
        await this.syncProxy()
        this.log(`core running version=${version} mixed=${mixedPort} controller=${controllerPort}`)
        return await this.status()
      } catch (error) {
        if (attempt !== this.generation) return await this.status()
        try { this.core.logStream?.end() } catch {}
        this.core.logStream = null
        if (this.core.cancelled) {
          // Stopped on purpose while starting; not a failure.
          this.lastError = null
        } else {
          this.lastError = String(error?.message || error)
          this.log(`start failed: ${this.lastError}`)
        }
        await this.stopCore({ keepError: true })
        throw error
      } finally {
        if (attempt === this.generation) this.core.starting = false
      }
    })()
    return await this.core.readyPromise
  }

  async reload() {
    if (this.core.running || this.core.starting) {
      const stopping = this.stopCore({ keepProxy: true, keepError: true })
      const generation = this.generation
      await stopping
      if (generation !== this.generation) return this.status()
    }
    return await this.ensureRunning()
  }

  async stopCore(options = {}) {
    this.generation++
    this.core.starting = false
    this.core.cancelled = true
    this.core.readyPromise = null
    if (!this.stopping) {
      this.stopping = this.stopInstance(options).finally(() => { this.stopping = null })
    }
    await this.stopping
    if (!options.keepProxy && this.state.proxyBackup) this.restoreMagpieProxy()
  }

  async stopInstance({ keepProxy = false, keepError = false } = {}) {
    this.providerIndex = null
    const child = this.core.child
    const pid = this.core.pid
    this.failureWatch.stop()
    if (!keepError) this.lastError = null
    this.core.child = null
    this.core.running = false
    this.core.ready = false
    this.core.knownNames = null
    try { this.core.logStream?.end() } catch {}
    this.core.logStream = null
    if (!keepProxy) this.restoreMagpieProxy()
    // Provider proxies point at listeners of this core; once it is gone they
    // would name a dead port, so give every provider its own value back.
    this.restoreProviderProxies()
    const shared = readJson(this.coreInfoPath, null)
    if (pid && pidAlive(pid)) {
      const owned = child && child.pid === pid && child.exitCode === null && !child.signalCode
      const attached = !child && shared?.pid === pid && shared.controllerPort === this.core.controllerPort &&
        shared.startedAt === this.core.startedAt && await this.liveCore(shared)
      if (owned || attached) {
        if (!await terminatePid(pid)) throw new Error('未能停止 mihomo，已保留运行记录')
      } else if (pidAlive(pid)) {
        this.lastError = '无法确认核心归属，已跳过停止操作'
        throw new Error(this.lastError)
      }
    }
    this.core.pid = null
    this.core.version = null
    this.core.startedAt = 0
    const latest = readJson(this.coreInfoPath, null)
    if (!pidAlive(latest?.pid) && !pidAlive(pid)) {
      try { writePrivate(path.join(this.dataDir, 'core.pid'), '') } catch {}
      try { writeJson(this.coreInfoPath, {}) } catch {}
      try { fs.unlinkSync(this.configPath) } catch {}
    }
    if (keepProxy) return
    this.log('core stopped')
  }

  handleCoreExit(code, signal) {
    this.providerIndex = null
    this.log(`core exited unexpectedly code=${code} signal=${signal ?? ''}`)
    this.failureWatch.stop()
    try { this.core.logStream?.end() } catch {}
    this.core.logStream = null
    this.core.child = null
    this.core.pid = null
    this.core.knownNames = null
    this.core.running = false
    this.core.ready = false
    this.core.version = null
    this.core.startedAt = 0
    try { writeJson(this.coreInfoPath, {}) } catch {}
    try { fs.unlinkSync(this.configPath) } catch {}
    this.restoreMagpieProxy()
    this.restoreProviderProxies()
    if (!this.disposed) this.lastError = `mihomo 核心已退出（code=${code}${signal ? ', ' + signal : ''}）`
  }

  /** Put every provider's own `proxy` back (only where our value is still there). */
  restoreProviderProxies() {
    const ids = new Set([
      ...Object.keys(this.state.providerRoutes || {}),
      ...Object.keys(this.state.providerBackup || {}),
    ])
    let changed = false
    for (const id of ids) {
      try { if (restoreProviderProxy(this.base, this.state, id)) changed = true } catch {}
    }
    if (changed) this.save()
    return changed
  }

  async reapplySelection() {
    if (!this.core.ready) return
    for (const [group, name] of Object.entries(this.state.selection || {})) {
      if (!this.core.ready) return
      if (typeof group !== 'string' || typeof name !== 'string' || !group || !name) continue
      try {
        await apiRequest(this.core.controllerPort, this.state.secret, 'PUT', `/proxies/${encodeURIComponent(group)}`, { name })
      } catch {}
    }
  }

  /** Re-point providers that have a route at their dedicated listener (idempotent). */
  reapplyProviders() {
    const routes = this.state.providerRoutes || {}
    const known = this.core.knownNames
    let changed = false
    for (const [id, route] of Object.entries(routes)) {
      if (!route || !Number.isInteger(Number(route.port)) || route.port < 18100 || route.port >= 18200) continue
      if (known && !known.has(route.node)) {
        // The active profile has no such node: there is no listener on that
        // port, so give the provider its own proxy setting back.
        try { if (restoreProviderProxy(this.base, this.state, id)) changed = true } catch {}
        continue
      }
      try { if (setProviderProxy(this.base, this.state, id, 'http://127.0.0.1:' + route.port, () => this.save())) changed = true }
      catch (error) { this.log(error.message) }
    }
    if (changed) this.save()
    return changed
  }

  // ── Magpie proxy takeover ───────────────────────────────────────────────
  async syncProxy() {
    if (!this.settings().takeOverMagpie) return
    if (!this.core.running || !this.core.ready) return
    try {
      const url = `http://127.0.0.1:${this.core.mixedPort}`
      takeOverSettings(this.base, this.state, url, () => this.save())
    } catch (error) {
      this.lastError = `写入 Magpie 代理设置失败：${error?.message || error}`
      this.log(this.lastError)
    }
  }

  restoreMagpieProxy() {
    try {
      const result = restoreSettings(this.base, this.state)
      this.save()
      if (result.restored) this.log('Magpie proxy restored')
      return result
    } catch (error) {
      this.log(`restore proxy failed: ${error?.message || error}`)
      return { restored: false }
    }
  }

  // ── settings ────────────────────────────────────────────────────────────
  async updateSettings(input = {}) {
    for (const [key, value] of Object.entries(input)) {
      const valid = key === 'mode' ? ['rule', 'global', 'direct'].includes(value)
        : ['autoStart', 'takeOverMagpie'].includes(key) && typeof value === 'boolean'
      if (!valid) throw new Error('不允许从页面修改此设置')
    }
    const prev = { ...this.state.settings }
    const next = { ...prev, ...input }
    this.state.settings = next
    this.save()

    if (this.core.running && this.core.ready) {
      if (next.mode !== prev.mode) {
        try { await apiRequest(this.core.controllerPort, this.state.secret, 'PATCH', '/configs', { mode: next.mode }) } catch (error) { this.lastError = String(error?.message || error) }
        this.watchFailures()
      }
      if (next.takeOverMagpie) await this.syncProxy()
      else this.restoreMagpieProxy()
    } else if (next.autoStart && this.state.activeProfileId && !this.core.starting) {
      this.autoStartQuietly()
    }
    return await this.status()
  }

  // ── proxies / delay tests ───────────────────────────────────────────────
  async proxies() {
    if (!this.core.running || !this.core.ready) {
      return { running: Boolean(this.core.running), starting: Boolean(this.core.starting), groups: [], mode: this.settings().mode, delayTestUrl: publicEndpoint(this.settings().delayTestUrl) }
    }
    try {
      const payload = await apiRequest(this.core.controllerPort, this.state.secret, 'GET', '/proxies', undefined, 6000)
      const { mode, delayTestUrl } = this.settings()
      return { running: true, ...summarizeProxies(payload, { mode, ruleTarget: this.core.ruleTarget }), mode, delayTestUrl: publicEndpoint(delayTestUrl) }
    } catch (error) {
      return { running: true, groups: [], mode: this.settings().mode, delayTestUrl: publicEndpoint(this.settings().delayTestUrl), error: scrub(error?.message || error) }
    }
  }

  async selectNode(input = {}) {
    if (!this.core.running || !this.core.ready) throw new Error('核心正在启动，请稍候')
    const group = String(input.group || '')
    const name = String(input.name || '')
    if (!group || !name) throw new Error('缺少分组或节点')
    await apiRequest(this.core.controllerPort, this.state.secret, 'PUT', `/proxies/${encodeURIComponent(group)}`, { name })
    this.state.selection = { ...(this.state.selection || {}), [group]: name }
    this.save()
    return { selected: { group, name }, ...(await this.proxies()) }
  }

  async nodeProvider(name) {
    if (this.core.knownNames?.has(name)) return null
    const port = this.core.controllerPort
    if (!this.providerIndex || this.providerIndex.port !== port || this.providerIndex.expires <= Date.now()) {
      const directory = apiRequest(port, this.state.secret, 'GET', '/providers/proxies').then(({ providers }) => {
        const index = new Map()
        for (const [provider, source] of Object.entries(providers || {})) {
          if (source?.vehicleType === 'Compatible' || !Array.isArray(source?.proxies)) continue
          for (const node of source.proxies) {
            if (node?.name && !index.has(node.name)) index.set(node.name, provider)
          }
        }
        return index
      })
      this.providerIndex = { port, directory, expires: Date.now() + 10000 }
    }
    const index = await this.providerIndex.directory
    return index.get(name)
  }

  async testNode(name, timeout = 5000, profileId) {
    if (profileId && profileId !== this.state.activeProfileId) throw new Error('当前配置已更换')
    if (!this.core.running || !this.core.ready) throw new Error('核心正在启动，请稍候')
    if (!name || name.length > 1024) throw new Error('无效节点名')
    timeout = Math.max(500, Math.min(15000, Math.trunc(Number(timeout)) || 5000))
    const url = this.settings().delayTestUrl
    const generation = this.generation
    const provider = await this.nodeProvider(name)
    if (generation !== this.generation || !this.core.ready) throw new Error('核心状态已变化，请重新测速')
    const node = encodeURIComponent(name)
    const endpoint = provider ? '/providers/proxies/' + encodeURIComponent(provider) + '/' + node + '/healthcheck'
      : '/proxies/' + node + '/delay'
    const result = await apiRequest(
      this.core.controllerPort, this.state.secret, 'GET',
      `${endpoint}?timeout=${timeout}&url=${encodeURIComponent(url)}`,
      undefined, timeout + 2500,
    )
    return { name, delay: Number.isFinite(result?.delay) ? result.delay : null }
  }

  // ── per-provider routing ────────────────────────────────────────────────
  readProviders() {
    const pf = readProvidersFile(this.base)
    return pf ? pf.raw.providers : []
  }

  async listProviderRoutes() {
    const routes = this.state.providerRoutes || {}
    const providers = this.readProviders()
      .filter((p) => p && typeof p === 'object' && p.id && (p.hidden !== true || routes[String(p.id)]))
      .map((p) => {
        const id = String(p.id)
        return {
          id,
          name: String(p.name || id),
          off: p.off === true,
          proxy: publicEndpoint(p.proxy),
          route: routes[id] && routes[id].node ? { node: routes[id].node, port: routes[id].port } : null,
        }
      })
    return { providers, routes }
  }

  async allocateRoutePort(routes) {
    const used = new Set(Object.values(routes).map((r) => Number(r && r.port)).filter((n) => Number.isInteger(n)))
    if (this.core.mixedPort) used.add(Number(this.core.mixedPort))
    if (this.core.controllerPort) used.add(Number(this.core.controllerPort))
    for (let port = 18100; port < 18200; port += 1) {
      if (used.has(port)) continue
      if (await portAvailable(port)) return port
    }
    throw new Error('没有空闲的本地端口（18100-18199）')
  }

  async setProviderRoute(input = {}) {
    const id = String(input.provider || '')
    const node = typeof input.node === 'string' ? input.node.trim() : ''
    if (!id || ['__proto__', 'constructor', 'prototype'].includes(id)) throw new Error('缺少或无效的供应商 id')
    const routes = { ...(this.state.providerRoutes || {}) }
    if (!node) {
      if (!routes[id]) return await this.listProviderRoutes()
      delete routes[id]
      this.state.providerRoutes = routes
      try { restoreProviderProxy(this.base, this.state, id) } catch {}
      this.save()
      if ((this.core.running || this.core.starting) && this.activeProfile()) {
        try { await this.reload() } catch (error) { this.lastError = String(error?.message || error) }
      }
      return await this.listProviderRoutes()
    }
    if (!this.core.running || !this.core.ready) throw new Error('核心正在启动，请稍候')
    if (!this.readProviders().some((p) => p && String(p.id) === id)) throw new Error('Magpie 里没有这个供应商')
    if (this.core.knownNames && !this.core.knownNames.has(node)) throw new Error(`当前配置里没有节点：${node}`)
    let port = routes[id]?.port
    if (!Number.isInteger(port) || port < 18100 || port >= 18200) port = await this.allocateRoutePort(routes)
    routes[id] = { node, port }
    this.state.providerRoutes = routes
    this.save()
    this.log(`provider route: ${id} -> ${node} (127.0.0.1:${port})`)
    try { await this.reload() } catch (error) { this.lastError = String(error?.message || error); throw error }
    if (this.state.providerBackup[id]?.wrote !== 'http://127.0.0.1:' + port) throw new Error('写入 providers.json 失败')
    return await this.listProviderRoutes()
  }

  // ── own strategy groups ────────────────────────────────────────────────
  /** The running config of the active profile, without the own groups. */
  baseConfig(data) {
    const settings = this.settings()
    const listeners = buildListeners(this.state.providerRoutes, this.core.knownNames)
    return buildMihomoConfig(data, {
      mode: settings.mode,
      mixedPort: this.core.mixedPort || settings.mixedPort,
      controllerPort: this.core.controllerPort || settings.controllerPort,
      secret: this.state.secret,
      listeners,
      trustedOrigins: this.trustedOrigins,
    })
  }

  /** Push a config into the running core and restore the node selection. */
  async installGroups(config, selection, required) {
    this.providerIndex = null
    const port = this.core.controllerPort
    const secret = this.state.secret
    const payload = JSON.stringify(config)
    await apiRequest(port, secret, 'PUT', '/configs', { payload }, 20000)
    if (!this.core.ready || this.disposed) throw new Error('核心已停止')
    this.core.ruleTarget = defaultPolicy(config)
    for (const [group, name] of Object.entries(selection || {})) {
      if (typeof name !== 'string' || !name) continue
      try {
        await apiRequest(port, secret, 'PUT', '/proxies/' + encodeURIComponent(group), { name })
      } catch (error) {
        if (group === required || (error.status !== 400 && error.status !== 404)) throw error
      }
    }
    writePrivate(this.configPath, payload)
  }

  /**
   * List, save and delete the profile's own strategy groups. The groups are
   * only added to the running config, the subscription file stays untouched.
   */
  async manageGroups(action, args = {}) {
    const profile = this.activeProfile()
    if (!profile || args.profileId !== profile.id) throw new Error('当前配置已变化，请重新打开策略组')
    if (this.core.starting || this.stopping) throw new Error('核心正在切换，请稍后再试')
    const { analyzeProfile } = await import('./subscription.mjs')
    const config = this.baseConfig(analyzeProfile(await this.readProfileText(profile)).data)
    const saved = profile.customGroups || []
    const previous = saved.find(group => group.id === args.id)
    let group = null
    if (action !== 'groups.delete') {
      const providers = config['proxy-providers'] && this.core.ready
        ? await apiRequest(this.core.controllerPort, this.state.secret, 'GET', '/providers/proxies') : {}
      const nodes = groupCatalog(config, providers)
      if (action === 'groups.catalog') return { nodes, groups: saved }
      group = makeGroup(args, saved, nodes, config)
    } else if (!previous) throw new Error('要删除的策略组不存在')
    const customGroups = previous
      ? saved.flatMap(item => item.id !== previous.id ? [item] : group ? [group] : [])
      : [...saved, group]
    let selection = updateSelection(this.state.selection, previous, group)
    const runtime = withGroups(config, customGroups, this.settings().delayTestUrl)
    const mode = this.settings().mode
    let required = null
    if (args.use && group) {
      if (!this.core.ready || mode === 'direct') throw new Error('请先启动核心，并切换至规则或全局模式')
      required = mode === 'global' ? 'GLOBAL' : defaultPolicy(runtime)
      selection = { ...selection, [required]: group.name }
    }
    const before = { customGroups: profile.customGroups, selection: { ...this.state.selection } }
    const running = this.core.ready
    this.failureWatch.stop()
    try {
      if (running) await this.installGroups(runtime, selection, required)
      profile.customGroups = customGroups
      this.state.selection = selection
      this.save()
    } catch (error) {
      if (before.customGroups) profile.customGroups = before.customGroups
      else delete profile.customGroups
      this.state.selection = before.selection
      if (running && this.core.ready && !this.disposed) {
        try {
          const fallback = this.applyCustomGroups(
            this.baseConfig(analyzeProfile(await this.readProfileText(profile)).data), before.customGroups,
          )
          await this.installGroups(fallback, this.state.selection || {})
        } catch {
          await this.stopCore()
          throw new Error('策略组未能生效，已还原原配置并停止核心，请重新启动')
        }
      }
      throw new Error('策略组未保存。' + String(error?.message || error))
    } finally {
      this.watchFailures()
    }
    return { group, using: required }
  }

  /** Watch mihomo's dial failures and retest the group that carried them. */
  watchFailures() {
    if (!this.core.ready || this.disposed) return this.failureWatch.stop()
    this.failureWatch.start({
      port: this.core.controllerPort, secret: this.state.secret,
      groups: this.activeProfile()?.customGroups,
      url: this.settings().delayTestUrl, mode: this.settings().mode,
    })
  }

  // ── reporting ───────────────────────────────────────────────────────────
  tailLogs(count = 100) {
    return readLogTail(path.join(this.runtimeDir, 'core.log'), count, this.logLines)
  }

  async status() {
    const settings = this.settings()
    const profile = this.activeProfile()
    const magpie = readJson(this.settingsPath, {})
    const customGroups = (profile?.customGroups || []).map(({ id, name, kind, retest }) => ({ id, name, kind, retest: retest !== false }))
    return {
      running: Boolean(this.core.running && this.core.ready),
      starting: Boolean(this.core.starting || (this.preparing && settings.autoStart && profile && !this.core.cancelled)),
      pluginVersion: PLUGIN_VERSION,
      coreVersion: this.core.version || null,
      mixedPort: this.core.running ? this.core.mixedPort : null,
      controllerPort: this.core.running ? this.core.controllerPort : null,
      mode: settings.mode,
      appearance: this.state.appearance,
      autoStart: settings.autoStart,
      takeOverMagpie: settings.takeOverMagpie,
      magpieProxy: publicEndpoint(magpie?.proxy),
      delayTestUrl: publicEndpoint(settings.delayTestUrl),
      activeProfileId: this.state.activeProfileId,
      activeProfileName: profile?.name ?? null,
      profilesCount: this.state.profiles.length,
      customGroups,
      failover: this.failureWatch.status(),
      uptimeMs: this.core.running && this.core.startedAt ? Date.now() - this.core.startedAt : 0,
      lastError: this.lastError ? scrub(this.lastError) : null,
      platform: process.platform,
      arch: process.arch,
      dataDir: this.dataDir,
    }
  }

  async traffic() {
    if (!this.core.running || !this.core.ready) return null
    const payload = await apiRequest(this.core.controllerPort, this.state.secret, 'GET', '/connections', undefined, 1600)
    return summarizeConnections(payload)
  }

  async snapshot() {
    const [proxies, traffic] = await Promise.all([
      this.proxies().catch(() => ({ running: false, groups: [] })),
      this.traffic().catch(() => null),
    ])
    return {
      generatedAt: new Date().toISOString(),
      status: await this.status(),
      profiles: { activeId: this.state.activeProfileId, profiles: this.state.profiles.map(profile =>
        this.publicProfile(profile, profile.id === this.state.activeProfileId ? proxies.notices || [] : [])) },
      proxies, traffic,
      providerRoutes: await this.listProviderRoutes().catch(() => ({ providers: [], routes: {} })),
    }
  }

  async dispatch(action, args = {}) {
    switch (action) {
      case 'state': return await this.snapshot()
      case 'status': return await this.status()
      case 'profiles.list': return { activeId: this.state.activeProfileId, profiles: this.state.profiles.map((p) => this.publicProfile(p)) }
      case 'profiles.read': return await this.readProfile(args)
      case 'profiles.add': { const r = await this.addProfile(args); this.log(`添加配置：${args?.name || (args?.url ? 'subscription' : 'YAML')}`); return r }
      case 'profiles.update': return await this.updateProfile(args)
      case 'profiles.quota': return this.updateQuota(args)
      case 'profiles.delete': return await this.deleteProfile(args)
      case 'profiles.activate': return await this.activateProfile(args)
      case 'groups.catalog': return await this.manageGroups('groups.catalog', args)
      case 'groups.save': return await this.manageGroups('groups.save', args)
      case 'groups.delete': return await this.manageGroups('groups.delete', args)
      case 'core.start': return await this.ensureRunning()
      case 'core.stop': await this.stopCore(); return await this.status()
      case 'core.restart': return await this.reload()
      case 'settings.update': return await this.updateSettings(args)
      case 'appearance.update': {
        const appearance = appearanceSettings(args)
        if (appearance.theme !== args.theme || appearance.accent !== args.accent) throw new Error('无效的外观设置')
        this.state.appearance = appearance
        this.save()
        return appearance
      }
      case 'proxies.list': return await this.proxies()
      case 'proxies.select': return await this.selectNode(args)
      case 'proxies.test': return await this.testNode(String(args.name || ''), Number(args.timeout) || 5000, args.profileId)
      case 'providerRoutes.list': return await this.listProviderRoutes()
      case 'providerRoutes.set': return await this.setProviderRoute(args)
      case 'logs': return { logs: this.tailLogs(Number(args.count) || 120) }
      default: throw new Error(`未知操作：${action}`)
    }
  }

  async handleRpc(payload) {
    try {
      if (!payload || typeof payload.action !== 'string') throw new Error('缺少 action')
      return { ok: true, value: await this.dispatch(payload.action, payload.args && typeof payload.args === 'object' ? payload.args : {}) }
    } catch (error) {
      return { ok: false, error: { code: 'magpie-proxy-center/error', message: scrub(error?.message || error) } }
    }
  }
}
