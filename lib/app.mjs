// The controller: owns plugin state, mihomo lifecycle and Magpie takeover.
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import net from 'node:net'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { magpieConfigDir, DATA_DIR_NAME, DEFAULT_SETTINGS, appearanceSettings, readJson, writeJson, loadState, saveState } from './state.mjs'
import { analyzeProfile, fetchSubscription } from './subscription.mjs'
import { buildMihomoConfig, buildListeners } from './config.mjs'
import { ensureCoreBinary, spawnMihomo, waitForCore, pidAlive, terminatePid } from './core.mjs'
import { apiRequest, mihomoVersion, summarizeProxies, defaultPolicy, summarizeConnections, testableNodes, isNotice } from './api.mjs'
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
    this.profilesDir = path.join(this.dataDir, 'profiles')
    this.settingsPath = path.join(this.base, 'settings.json')
    this.state = loadState(this.dataDir)
    this.core = {
      child: null, getStderrTail: null, pid: null, mixedPort: null, controllerPort: null,
      version: null, running: false, ready: false, starting: false, startedAt: 0, readyPromise: null,
      logStream: null, knownNames: null, cancelled: false, ruleTarget: null,
    }
    this.lastError = ''
    this.logLines = []
    this.disposed = false
  }

  settings() {
    return { ...DEFAULT_SETTINGS, ...this.state.settings }
  }

  save() {
    saveState(this.dataDir, this.state)
  }

  log(message) {
    const line = `[proxy-center] ${message}`
    try { console.log(line) } catch {}
    this.logLines.push(`${new Date().toISOString()} ${line}`)
    if (this.logLines.length > 500) this.logLines.splice(0, this.logLines.length - 500)
  }

  /** Merge the Magpie plugin options (package.json defaults + user's) into settings. */
  applyOptions(options = {}) {
    if (!options || typeof options !== 'object') return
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
      if (Number.isInteger(port) && port > 0 && port < 65536) { next[key] = port; changed = true }
    }
    if (typeof options.corePath === 'string') { next.corePath = options.corePath.trim(); changed = true }
    if (changed) {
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
    this.applyOptions(options)
    await fsp.mkdir(this.runtimeDir, { recursive: true })
    await fsp.mkdir(this.profilesDir, { recursive: true })
    this.save()
    await this.copyGeoData()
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
    return path.join(this.profilesDir, `${profile.id}.yaml`)
  }

  activeProfile() {
    return this.state.profiles.find((p) => p.id === this.state.activeProfileId) || null
  }

  publicProfile(p) {
    let url = null
    if (p.url) {
      try { url = new URL(p.url).origin } catch {}
    }
    return {
      id: p.id, name: p.name, type: p.type, url,
      notices: Array.isArray(p.notices) ? p.notices : [],
      createdAt: p.createdAt ?? null, updatedAt: p.updatedAt ?? null,
      proxyCount: p.proxyCount ?? 0, groupCount: p.groupCount ?? 0,
      active: p.id === this.state.activeProfileId,
    }
  }

  async readProfileText(profile) {
    try {
      return await fsp.readFile(this.profilePath(profile), 'utf8')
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
    const url = typeof input.url === 'string' ? input.url.trim() : ''
    const content = typeof input.content === 'string' ? input.content.trim() : ''
    if (!url && !content) throw new Error('请填写订阅链接或粘贴 YAML 配置')
    let text = content
    let type = 'file'
    let sourceUrl = null
    if (url) {
      text = await fetchSubscription(url)
      type = 'url'
      sourceUrl = url
    }
    const parsed = analyzeProfile(text)
    const profile = {
      id: crypto.randomUUID(),
      name: cleanName(input.name) || (sourceUrl ? new URL(sourceUrl).hostname : `配置 ${this.state.profiles.length + 1}`),
      type, url: sourceUrl,
      createdAt: Date.now(), updatedAt: Date.now(),
      ...profileDetails(parsed),
    }
    await fsp.writeFile(this.profilePath(profile), text, 'utf8')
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
    const profile = this.state.profiles.find((p) => p.id === input.id)
    if (!profile) throw new Error('配置不存在')
    let text
    if (typeof input.content === 'string' && input.content.trim()) text = input.content.trim()
    else if (profile.type === 'url' && profile.url) text = await fetchSubscription(profile.url)
    else throw new Error('没有可更新的内容')
    const parsed = analyzeProfile(text)
    await fsp.writeFile(this.profilePath(profile), text, 'utf8')
    profile.updatedAt = Date.now()
    Object.assign(profile, profileDetails(parsed))
    if (typeof input.name === 'string' && input.name.trim()) profile.name = cleanName(input.name)
    this.save()
    if (profile.id === this.state.activeProfileId && this.core.running) {
      this.reloadQuietly()
    }
    return { profile: this.publicProfile(profile) }
  }

  async deleteProfile(input = {}) {
    const index = this.state.profiles.findIndex((p) => p.id === input.id)
    if (index < 0) throw new Error('配置不存在')
    const [profile] = this.state.profiles.splice(index, 1)
    try { await fsp.unlink(this.profilePath(profile)) } catch {}
    if (this.state.activeProfileId === profile.id) {
      await this.stopCore()
      this.state.activeProfileId = null
    }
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
    for (let i = 0; i < 80; i += 1) {
      const port = preferred + i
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

  async ensureRunning() {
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
    this.core.readyPromise = (async () => {
      try {
        const shared = readJson(this.coreInfoPath, null)
        if (shared && pidAlive(shared.pid)) {
          const version = await mihomoVersion(shared.controllerPort, shared.secret, 1500)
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
              const source = analyzeProfile(await this.readProfileText(profile)).data
              this.core.knownNames = this.profileNameSet(source)
              this.core.ruleTarget = defaultPolicy(source)
            } catch {
              this.core.knownNames = null
            }
            await this.reapplySelection()
            this.reapplyProviders()
            await this.syncProxy()
            this.log(`attached to existing core pid=${shared.pid} mixed=${shared.mixedPort}`)
            return await this.status()
          }
        }

        const settings = this.settings()
        const text = await this.readProfileText(profile)
        const parsed = analyzeProfile(text)
        this.core.knownNames = this.profileNameSet(parsed.data)
        const secret = this.state.secret
        const mixedPort = await this.chooseFreePort(Number(settings.mixedPort) || 18090)
        const controllerPort = await this.chooseFreePort(Number(settings.controllerPort) || 18091, new Set([mixedPort]))

        const binary = await ensureCoreBinary({
          packageDir: PACKAGE_DIR, dataDir: this.dataDir, settings,
          log: (line) => this.log(line),
        })
        const listeners = buildListeners(this.state.providerRoutes, this.core.knownNames)
        const config = buildMihomoConfig(parsed.data, { mode: settings.mode, mixedPort, controllerPort, secret, listeners })
        this.core.ruleTarget = defaultPolicy(config)
        await fsp.mkdir(this.runtimeDir, { recursive: true })
        const configPath = path.join(this.runtimeDir, 'config.yaml')
        await fsp.writeFile(configPath, JSON.stringify(config, null, 2), 'utf8')

        const logPath = path.join(this.runtimeDir, 'core.log')
        try {
          const st = fs.statSync(logPath)
          if (st.size > 4 * 1024 * 1024) fs.renameSync(logPath, `${logPath}.1`)
        } catch {}
        fs.appendFileSync(logPath, `${new Date().toISOString()} [proxy-center] starting core mixed=${mixedPort} controller=${controllerPort}\n`)
        const stream = fs.createWriteStream(logPath, { flags: 'a' })
        stream.on('error', () => {})
        this.core.logStream = stream

        const { child, getStderrTail } = spawnMihomo({
          binary, dataDir: this.dataDir, configPath,
          onLog: (line) => {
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

        const version = await waitForCore({ controllerPort, secret, child, getStderrTail, timeoutMs: 30000 })
        this.core.version = version
        this.core.ready = true
        this.core.startedAt = Date.now()
        writeJson(this.coreInfoPath, { pid: child.pid, mixedPort, controllerPort, secret, startedAt: this.core.startedAt })
        try { fs.writeFileSync(path.join(this.dataDir, 'core.pid'), String(child.pid)) } catch {}

        await this.reapplySelection()
        this.reapplyProviders()
        await this.syncProxy()
        this.log(`core running version=${version} mixed=${mixedPort} controller=${controllerPort}`)
        return await this.status()
      } catch (error) {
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
        this.core.starting = false
      }
    })()
    return await this.core.readyPromise
  }

  async reload() {
    if (this.core.running || this.core.starting) await this.stopCore({ keepProxy: true, keepError: true })
    return await this.ensureRunning()
  }

  async stopCore({ keepProxy = false, keepError = false } = {}) {
    const child = this.core.child
    this.core.child = null
    this.core.readyPromise = null
    this.core.cancelled = true
    this.core.knownNames = null
    try { this.core.logStream?.end() } catch {}
    this.core.logStream = null
    if (!keepProxy) this.restoreMagpieProxy()
    // Provider proxies point at listeners of this core; once it is gone they
    // would name a dead port, so give every provider its own value back.
    this.restoreProviderProxies()
    const shared = readJson(this.coreInfoPath, null)
    const pid = this.core.pid || (shared && shared.pid) || child?.pid
    if (pid && pidAlive(pid)) {
      try { await terminatePid(pid) } catch {}
    }
    try { child?.kill?.() } catch {}
    this.core.pid = null
    this.core.running = false
    this.core.ready = false
    this.core.version = null
    this.core.startedAt = 0
    try { fs.writeFileSync(path.join(this.dataDir, 'core.pid'), '') } catch {}
    try { writeJson(this.coreInfoPath, {}) } catch {}
    if (!keepError) this.lastError = null
    if (keepProxy) return
    this.log('core stopped')
  }

  handleCoreExit(code, signal) {
    this.log(`core exited unexpectedly code=${code} signal=${signal ?? ''}`)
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
      if (!route || !Number.isInteger(Number(route.port))) continue
      if (known && !known.has(route.node)) {
        // The active profile has no such node: there is no listener on that
        // port, so give the provider its own proxy setting back.
        try { if (restoreProviderProxy(this.base, this.state, id)) changed = true } catch {}
        continue
      }
      try { if (setProviderProxy(this.base, this.state, id, `http://127.0.0.1:${route.port}`)) changed = true } catch {}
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
      takeOverSettings(this.base, this.state, url)
      this.save()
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
    const prev = { ...this.state.settings }
    const next = { ...this.state.settings }
    if (typeof input.autoStart === 'boolean') next.autoStart = input.autoStart
    if (typeof input.takeOverMagpie === 'boolean') next.takeOverMagpie = input.takeOverMagpie
    if (typeof input.mode === 'string' && ['rule', 'global', 'direct'].includes(input.mode)) next.mode = input.mode
    if (typeof input.delayTestUrl === 'string' && /^https?:\/\//.test(input.delayTestUrl)) next.delayTestUrl = input.delayTestUrl
    if (input.mixedPort !== undefined && Number.isInteger(Number(input.mixedPort))) next.mixedPort = Number(input.mixedPort)
    if (input.controllerPort !== undefined && Number.isInteger(Number(input.controllerPort))) next.controllerPort = Number(input.controllerPort)
    if (typeof input.corePath === 'string') next.corePath = input.corePath.trim()
    this.state.settings = next
    this.save()

    if (this.core.running && this.core.ready) {
      if (next.mode !== prev.mode) {
        try { await apiRequest(this.core.controllerPort, this.state.secret, 'PATCH', '/configs', { mode: next.mode }) } catch (error) { this.lastError = String(error?.message || error) }
      }
      if (next.takeOverMagpie) await this.syncProxy()
      else this.restoreMagpieProxy()
      if (next.mixedPort !== prev.mixedPort || next.controllerPort !== prev.controllerPort || next.corePath !== prev.corePath) {
        try { await this.reload() } catch (error) { this.lastError = String(error?.message || error) }
      }
    } else if (next.autoStart && this.state.activeProfileId && !this.core.starting) {
      this.autoStartQuietly()
    }
    return await this.status()
  }

  // ── proxies / delay tests ───────────────────────────────────────────────
  async proxies() {
    if (!this.core.running || !this.core.ready) {
      return { running: Boolean(this.core.running), starting: Boolean(this.core.starting), groups: [], mode: this.settings().mode, delayTestUrl: this.settings().delayTestUrl }
    }
    try {
      const payload = await apiRequest(this.core.controllerPort, this.state.secret, 'GET', '/proxies', undefined, 6000)
      const { mode, delayTestUrl } = this.settings()
      return { running: true, ...summarizeProxies(payload, { mode, ruleTarget: this.core.ruleTarget }), mode, delayTestUrl }
    } catch (error) {
      return { running: true, groups: [], mode: this.settings().mode, delayTestUrl: this.settings().delayTestUrl, error: String(error?.message || error) }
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

  async testNode(name, timeout = 5000) {
    if (!this.core.running || !this.core.ready) throw new Error('核心正在启动，请稍候')
    const url = this.settings().delayTestUrl
    const result = await apiRequest(
      this.core.controllerPort, this.state.secret, 'GET',
      `/proxies/${encodeURIComponent(name)}/delay?timeout=${timeout}&url=${encodeURIComponent(url)}`,
      undefined, timeout + 2500,
    )
    return { name, delay: Number.isFinite(result?.delay) ? result.delay : null }
  }

  async testAllNodes() {
    if (!this.core.running || !this.core.ready) throw new Error('核心正在启动，请稍候')
    const px = await this.proxies()
    const names = testableNodes(px.groups)
    const results = Object.create(null)
    let cursor = 0
    const worker = async () => {
      for (;;) {
        const i = cursor++
        if (i >= names.length) return
        const name = names[i]
        try {
          const r = await this.testNode(name, 4000)
          results[name] = r.delay
        } catch {
          results[name] = null
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, Math.max(1, names.length)) }, () => worker()))
    return { results, ...(await this.proxies()) }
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
          proxy: typeof p.proxy === 'string' ? p.proxy : '',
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
    if (!id) throw new Error('缺少供应商 id')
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
    if (!Number.isInteger(port)) port = await this.allocateRoutePort(routes)
    routes[id] = { node, port }
    this.state.providerRoutes = routes
    if (!setProviderProxy(this.base, this.state, id, `http://127.0.0.1:${port}`)) throw new Error('写入 providers.json 失败')
    this.save()
    this.log(`provider route: ${id} -> ${node} (127.0.0.1:${port})`)
    try { await this.reload() } catch (error) { this.lastError = String(error?.message || error); throw error }
    return await this.listProviderRoutes()
  }

  // ── reporting ───────────────────────────────────────────────────────────
  tailLogs(count = 100) {
    try {
      const text = fs.readFileSync(path.join(this.runtimeDir, 'core.log'), 'utf8')
      const lines = text.split(/\r?\n/).filter(Boolean)
      return lines.slice(-count)
    } catch {
      return this.logLines.slice(-count)
    }
  }

  async status() {
    const settings = this.settings()
    const profile = this.activeProfile()
    const magpie = readJson(this.settingsPath, {})
    return {
      running: Boolean(this.core.running && this.core.ready),
      starting: Boolean(this.core.starting),
      pluginVersion: PLUGIN_VERSION,
      coreVersion: this.core.version || null,
      mixedPort: this.core.running ? this.core.mixedPort : null,
      controllerPort: this.core.running ? this.core.controllerPort : null,
      mode: settings.mode,
      appearance: this.state.appearance,
      autoStart: settings.autoStart,
      takeOverMagpie: settings.takeOverMagpie,
      magpieProxy: typeof magpie?.proxy === 'string' ? magpie.proxy : '',
      delayTestUrl: settings.delayTestUrl,
      activeProfileId: this.state.activeProfileId,
      activeProfileName: profile?.name ?? null,
      profilesCount: this.state.profiles.length,
      uptimeMs: this.core.running && this.core.startedAt ? Date.now() - this.core.startedAt : 0,
      lastError: this.lastError || null,
      platform: process.platform,
      arch: process.arch,
      dataDir: this.dataDir,
      logs: this.tailLogs(80),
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
      profiles: { activeId: this.state.activeProfileId, profiles: this.state.profiles.map((p) => this.publicProfile(p)) },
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
      case 'profiles.delete': return await this.deleteProfile(args)
      case 'profiles.activate': return await this.activateProfile(args)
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
      case 'proxies.test': return await this.testNode(String(args.name || ''), Number(args.timeout) || 5000)
      case 'proxies.testAll': return await this.testAllNodes()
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
      return { ok: false, error: { code: 'magpie-proxy-center/error', message: String(error?.message || error) } }
    }
  }
}
