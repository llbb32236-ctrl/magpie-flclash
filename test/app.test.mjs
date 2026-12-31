import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { ProxyCenterHost } from '../lib/app.mjs'
import { spawn } from 'node:child_process'
import { once } from 'node:events'

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-app-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

async function setup(t) {
  const configDir = tempDir(t)
  fs.writeFileSync(path.join(configDir, 'settings.json'), JSON.stringify({ proxy: 'http://127.0.0.1:7890', theme: 'dark' }))
  fs.writeFileSync(path.join(configDir, 'providers.json'), JSON.stringify({
    providers: [
      { id: 'p1', name: 'One', proxy: 'http://127.0.0.1:7000' },
      { id: 'p2', name: 'Two' },
    ],
  }))
  const host = new ProxyCenterHost({ configDir })
  await host.init({ autoStart: false, takeOverMagpie: true })
  host.state.secret = 'test-secret'
  host.state.providerRoutes = { p1: { node: 'A', port: 18100 }, p2: { node: 'B', port: 18101 } }
  host.save()
  return { configDir, host }
}

test('stopping the core restores Magpie proxy and every provider proxy', async (t) => {
  const { configDir, host } = await setup(t)
  // pretend the core is up and takeover already happened
  host.core.running = true
  host.core.ready = true
  host.core.mixedPort = 18090
  host.core.controllerPort = 18091
  await host.syncProxy()
  assert.equal(host.reapplyProviders(), true)
  assert.equal(readJson(path.join(configDir, 'settings.json')).proxy, 'http://127.0.0.1:18090')
  let providers = readJson(path.join(configDir, 'providers.json')).providers
  assert.equal(providers[0].proxy, 'http://127.0.0.1:18100')
  assert.equal(providers[1].proxy, 'http://127.0.0.1:18101')

  await host.stopCore()
  assert.equal(readJson(path.join(configDir, 'settings.json')).proxy, 'http://127.0.0.1:7890')
  assert.equal(readJson(path.join(configDir, 'settings.json')).theme, 'dark')
  providers = readJson(path.join(configDir, 'providers.json')).providers
  assert.equal(providers[0].proxy, 'http://127.0.0.1:7000')
  assert.equal('proxy' in providers[1], false)
  assert.deepEqual(host.state.providerBackup, {})
  // the configured routes stay on record for the next start
  assert.equal(host.state.providerRoutes.p1.port, 18100)
  assert.equal(readJson(path.join(configDir, 'proxy-center', 'state.json')).proxyBackup, null)
})

test('an unexpected core exit restores both Magpie proxy and provider proxies, and reports the error', async (t) => {
  const { configDir, host } = await setup(t)
  host.core.running = true
  host.core.ready = true
  host.core.mixedPort = 18090
  await host.syncProxy()
  host.reapplyProviders()

  host.handleCoreExit(1, null)
  assert.match(host.lastError, /核心已退出/)
  assert.equal(readJson(path.join(configDir, 'settings.json')).proxy, 'http://127.0.0.1:7890')
  const providers = readJson(path.join(configDir, 'providers.json')).providers
  assert.equal(providers[0].proxy, 'http://127.0.0.1:7000')
  assert.equal('proxy' in providers[1], false)
  assert.equal(host.core.running, false)
})

test('a provider route whose node is missing from the active profile is not applied', async (t) => {
  const { configDir, host } = await setup(t)
  host.core.knownNames = new Set(['A'])
  let changed = false
  // p2's node B is not in the profile: p2 stays untouched, p1 gets its listener
  changed = host.reapplyProviders()
  assert.equal(changed, true)
  const providers = readJson(path.join(configDir, 'providers.json')).providers
  assert.equal(providers[0].proxy, 'http://127.0.0.1:18100')
  assert.equal('proxy' in providers[1], false)
})

test('applyOptions merges only valid known options and ignores garbage', async (t) => {
  const { host } = await setup(t)
  host.applyOptions({ mode: 'global', autoStart: true, mixedPort: '19090', controllerPort: -5, corePath: '  /usr/bin/mihomo  ', takeOverMagpie: 'yes', nope: 1 })
  const settings = host.settings()
  assert.equal(settings.mode, 'global')
  assert.equal(settings.autoStart, true)
  assert.equal(settings.mixedPort, 19090)
  assert.equal(settings.controllerPort, 18091) // negative rejected
  assert.equal(settings.corePath, '/usr/bin/mihomo')
  assert.equal(settings.takeOverMagpie, true) // non-boolean ignored
  assert.equal(settings.nope, undefined)
})

test('snapshot never exposes profile YAML or the controller secret', async (t) => {
  const { host } = await setup(t)
  const snap = await host.snapshot()
  const text = JSON.stringify(snap)
  assert.equal(text.includes('test-secret'), false)
  assert.equal(snap.status.secret, undefined)
  assert.equal(snap.providerRoutes.providers.length, 2)
  assert.equal(snap.status.running, false)
})

const SAMPLE_YAML = [
  'proxies:',
  '  - name: A',
  '    type: ss',
  '    server: 192.0.2.1',
  '    port: 443',
  '    cipher: aes-128-gcm',
  '    password: x',
  '',
].join('\n')

test('adding a profile returns at once while the core starts in the background', async (t) => {
  const { host } = await setup(t)
  host.state.settings.autoStart = true
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let calls = 0
  host.ensureRunning = () => {
    calls += 1
    host.core.starting = true
    return gate.then(() => { host.core.starting = false; return { ok: true } })
  }
  const added = await host.addProfile({ name: 'new', content: SAMPLE_YAML })
  assert.equal(calls, 1)
  assert.equal(host.state.profiles.length, 1)
  assert.equal(host.state.activeProfileId, added.profile.id)
  assert.equal(host.state.profiles[0].name, 'new')
  assert.equal(fs.existsSync(host.profilePath(host.state.profiles[0])), true)
  release()
  await gate
})

test('adding a profile while the core runs reloads in the background', async (t) => {
  const { host } = await setup(t)
  host.core.running = true
  host.core.ready = true
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let calls = 0
  host.reload = () => { calls += 1; return gate }
  const added = await host.addProfile({ name: 'second', content: SAMPLE_YAML })
  assert.equal(calls, 1)
  assert.equal(host.state.activeProfileId, added.profile.id)
  release()
  await gate
})

test('a background start failure is kept in lastError for the page banner', async (t) => {
  const { host } = await setup(t)
  host.state.settings.autoStart = true
  host.state.activeProfileId = 'p1'
  host.ensureRunning = () => Promise.reject(new Error('下载 mihomo 核心失败（HTTP 403）'))
  host.autoStartQuietly()
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.match(host.lastError, /下载 mihomo 核心失败/)
})

test('saving appearance is persistent in an opaque iframe and never starts or changes the proxy', async (context) => {
  const { host, configDir } = await setup(context)
  host.state.settings.autoStart = true
  host.state.activeProfileId = 'pending'
  let started = false
  host.ensureRunning = async () => { started = true }
  const original = readJson(host.settingsPath)
  const reply = await host.handleRpc({ action: 'appearance.update', args: { theme: 'dark', accent: 'blue', mode: 'direct' } })
  assert.equal(reply.ok, true)
  assert.deepEqual((await new ProxyCenterHost({ configDir }).status()).appearance, { theme: 'dark', accent: 'blue' })
  assert.equal(host.settings().mode, 'rule')
  assert.equal(started, false)
  assert.deepEqual(readJson(host.settingsPath), original)
  const invalid = await host.handleRpc({ action: 'appearance.update', args: { theme: 'other', accent: 'url(fake)' } })
  assert.equal(invalid.ok, false)
  assert.deepEqual((await host.status()).appearance, { theme: 'dark', accent: 'blue' })
})

test('the subscription list only shows the origin and keeps the original URL for updates', async (context) => {
  const { host } = await setup(context)
  const secretURL = 'https://example.org/secret-path?token=secret-value'
  host.state.profiles.push({ id: 'sub', type: 'url', name: 'sample', url: secretURL })
  const snap = await host.snapshot()
  assert.equal(snap.profiles.profiles[0].url, 'https://example.org')
  assert.equal(host.state.profiles[0].url, secretURL)
  assert.doesNotMatch(JSON.stringify(snap), /secret-path|secret-value/)
  assert.equal(snap.traffic, null)
})

test('profile details separate notices while stopped and leave the original YAML intact', async (context) => {
  const { host } = await setup(context)
  const yaml = SAMPLE_YAML + '  - {name: "剩余流量：8 GB", type: socks5, server: 127.0.0.1, port: 9}\n'
  const { profile } = await host.addProfile({ content: yaml })
  assert.equal(profile.proxyCount, 1)
  assert.deepEqual(profile.notices, ['剩余流量：8 GB'])
  assert.equal((await host.readProfile({ id: profile.id })).content, yaml.trim())
  await host.updateProfile({ id: profile.id, content: SAMPLE_YAML })
  assert.deepEqual((await host.snapshot()).profiles.profiles[0].notices, [])
})

test('delay tests use the active profile and distinguish inline nodes from provider members', async context => {
  const { host } = await setup(context)
  const { profile } = await host.addProfile({ content: SAMPLE_YAML })
  const calls = []
  const controller = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost')
    calls.push(decodeURIComponent(url.pathname))
    if (url.pathname === '/providers/proxies') {
      response.end(JSON.stringify({ providers: { '集合 1': { proxies: [{ name: '美国 01' }, { name: '美国 02' }] } } }))
      return
    }
    response.end(JSON.stringify({ delay: 62 }))
  })
  controller.listen(0, '127.0.0.1')
  await once(controller, 'listening')
  context.after(() => controller.close())
  host.core.controllerPort = controller.address().port
  host.core.running = host.core.ready = true
  host.core.knownNames = new Set(['A'])
  await assert.rejects(host.dispatch('proxies.test', { name: 'A', profileId: 'stale' }), /配置已更换/)
  await assert.rejects(host.dispatch('proxies.testAll'), /未知操作/)
  const measure = name => host.dispatch('proxies.test', { name, profileId: profile.id })
  assert.equal((await measure('A')).delay, 62)
  const results = await Promise.all(['美国 01', '美国 02'].map(measure))
  assert.deepEqual(results.map(result => result.delay), [62, 62])
  assert.deepEqual(calls.sort(), [
    '/proxies/A/delay', '/providers/proxies', '/providers/proxies/集合 1/美国 01/healthcheck',
    '/providers/proxies/集合 1/美国 02/healthcheck',
  ].sort())
})

const GROUP_YAML = [
  'proxies:',
  '  - {name: "🇺🇸 US 洛杉矶 01", type: ss, server: 192.0.2.1, port: 443, cipher: aes-128-gcm, password: x}',
  '  - {name: "🇭🇰 HK 香港 01", type: ss, server: 192.0.2.2, port: 443, cipher: aes-128-gcm, password: x}',
  'proxy-groups:',
  '  - {name: "主线路", type: select, proxies: ["🇺🇸 US 洛杉矶 01", "🇭🇰 HK 香港 01"]}',
  'rules:',
  '  - MATCH,主线路',
].join('\n')

test('the plan usage of a profile is reported and can be set by hand', async (context) => {
  const { host } = await setup(context)
  const { profile } = await host.addProfile({ content: SAMPLE_YAML })
  host.state.profiles[0].userInfo = { upload: 10 * 1024 ** 3, download: 20 * 1024 ** 3, total: 100 * 1024 ** 3 }
  host.save()
  const snap = await host.snapshot()
  assert.equal(snap.profiles.profiles[0].quota.percent, 30)
  assert.equal(snap.profiles.profiles[0].quota.total, 100 * 1024 ** 3)
  const quota = await host.dispatch('profiles.quota', { id: profile.id, totalGB: 200 })
  assert.equal(quota.manualTotal, 200 * 1024 ** 3)
  const cleared = await host.dispatch('profiles.quota', { id: profile.id, totalGB: null })
  assert.equal(cleared.manualTotal, null)
})

test('the own strategy groups are listed, saved and deleted without touching the subscription file', async (context) => {
  const { host } = await setup(context)
  const { profile } = await host.addProfile({ content: GROUP_YAML })
  const original = (await host.readProfile({ id: profile.id })).content
  const catalog = await host.dispatch('groups.catalog', { profileId: profile.id })
  assert.deepEqual(catalog.nodes.map(node => node.name), ['🇺🇸 US 洛杉矶 01', '🇭🇰 HK 香港 01'])
  assert.deepEqual(catalog.groups, [])
  const saved = await host.dispatch('groups.save', { profileId: profile.id, name: '美国优选', kind: 'region', regions: ['US'] })
  assert.equal(saved.group.name, '美国优选')
  assert.equal(host.state.profiles[0].customGroups.length, 1)
  assert.equal((await host.readProfile({ id: profile.id })).content, original)
  assert.deepEqual((await host.status()).customGroups.map(group => group.name), ['美国优选'])
  const { analyzeProfile } = await import('../lib/subscription.mjs')
  const runtime = host.applyCustomGroups(host.baseConfig(analyzeProfile(original).data), host.state.profiles[0].customGroups)
  const own = runtime['proxy-groups'].find(group => group.name === '美国优选')
  assert.equal(own.type, 'url-test')
  assert.ok(runtime['proxy-groups'].find(group => group.name === '主线路').proxies.includes('美国优选'))
  await host.dispatch('groups.delete', { profileId: profile.id, id: saved.group.id })
  assert.equal(host.state.profiles[0].customGroups.length, 0)
  assert.equal((await host.readProfile({ id: profile.id })).content, original)
})

test('a group of another profile is never saved into the active one', async (context) => {
  const { host } = await setup(context)
  const { profile } = await host.addProfile({ content: GROUP_YAML })
  const reply = await host.handleRpc({ action: 'groups.save', args: { profileId: 'other', name: '美国优选', kind: 'region', regions: ['US'] } })
  assert.equal(reply.ok, false)
  assert.equal(host.state.profiles[0].customGroups, undefined)
})

test('page settings can never change the executable, network targets or listening ports', async context => {
  const { host } = await setup(context)
  const before = host.settings()
  for (const input of [{ corePath: 'ignored' }, { coreSha256: 'a'.repeat(64) }, { controllerPort: 3011 }, { mixedPort: 3211 }, { delayTestUrl: 'https://example.org' }, { mode: 'invalid' }]) {
    const reply = await host.handleRpc({ action: 'settings.update', args: input })
    assert.equal(reply.ok, false)
    assert.deepEqual(host.settings(), before)
  }
  const result = await host.handleRpc({ action: 'settings.update', args: { mode: 'direct', takeOverMagpie: false } })
  assert.equal(result.ok, true)
  assert.equal(host.settings().mode, 'direct')
})

test('disk PID alone never authorizes terminating a different process', async context => {
  const { host } = await setup(context)
  const unrelated = spawn(process.execPath, ['-e', 'setTimeout(()=>{},20000)'], { windowsHide: true, stdio: 'ignore' })
  context.after(() => unrelated.kill())
  await once(unrelated, 'spawn')
  fs.writeFileSync(host.coreInfoPath, JSON.stringify({ pid: unrelated.pid }))
  await host.stopCore()
  assert.doesNotThrow(() => process.kill(unrelated.pid, 0))
})

test('the dashboard omits logs and hides proxy credentials, including in provider routes', async context => {
  const { host, configDir } = await setup(context)
  const proxy = 'http://user:do-not-display@127.0.0.1:7800/private?q=do-not-display'
  fs.writeFileSync(host.settingsPath, JSON.stringify({proxy}))
  fs.writeFileSync(path.join(configDir, 'providers.json'), JSON.stringify({providers:[{id:'demo',proxy}]}))
  fs.writeFileSync(path.join(host.runtimeDir, 'core.log'), 'https://example.org/secret-path?token=do-not-display Authorization: Bearer do-not-display\n')
  const snapshot = await host.snapshot()
  assert.doesNotMatch(JSON.stringify(snapshot), /do-not-display|secret-path/)
  assert.equal(snapshot.status.magpieProxy, 'http://127.0.0.1:7800')
  assert.equal(snapshot.status.logs, undefined)
  const logs = await host.dispatch('logs', { count: 300 })
  assert.doesNotMatch(logs.logs.join(''), /do-not-display|secret-path/)
})

test('a damaged plugin state is preserved rather than replaced with empty defaults', context => {
  const configDir = tempDir(context)
  const directory = path.join(configDir, 'proxy-center')
  fs.mkdirSync(directory)
  const original = path.join(directory, 'state.json')
  fs.writeFileSync(original, '{incomplete')
  assert.throws(() => new ProxyCenterHost({ configDir }), /state.json/)
  assert.equal(fs.readFileSync(original, 'utf8'), '{incomplete')
})

test('stale takeover backups are applied at the next idle startup', async context => {
  const { host, configDir } = await setup(context)
  host.core.running = host.core.ready = true
  host.core.mixedPort = 18090
  await host.syncProxy()
  host.reapplyProviders()
  const next = new ProxyCenterHost({ configDir })
  await next.init({ autoStart: false })
  assert.equal(readJson(host.settingsPath).proxy, 'http://127.0.0.1:7890')
  assert.equal(readJson(path.join(configDir,'providers.json')).providers[0].proxy, 'http://127.0.0.1:7000')
  assert.equal(next.state.proxyBackup, null)
})

test('a rejected replacement preserves the prior profile and file permissions', async context => {
  const { host } = await setup(context)
  const { profile } = await host.addProfile({ content: SAMPLE_YAML })
  const oldFile = host.profilePath(profile)
  await assert.rejects(host.updateProfile({ id: profile.id, content: SAMPLE_YAML + 'rule-providers: {bad: {type: http, url: "http://localhost/example"}}' }))
  assert.equal(fs.readFileSync(oldFile, 'utf8'), SAMPLE_YAML.trim())
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(oldFile).mode & 0o777, 0o600)
    assert.equal(fs.statSync(host.profilesDir).mode & 0o777, 0o700)
  }
  assert.throws(() => host.profilePath({ id: '../invalid' }), /配置/)
})

test('stopping a pending start prevents it from resuming after its next await', async context => {
  const { host } = await setup(context)
  await host.addProfile({ content: SAMPLE_YAML })
  let release
  let entered
  const waiting = new Promise(resolve => { entered = resolve })
  const gate = new Promise(resolve => { release = resolve })
  host.readProfileText = async () => { entered(); await gate; return SAMPLE_YAML }
  let continued = false
  host.chooseFreePort = async () => { continued = true; throw new Error('unexpected continuation') }
  const pending = host.ensureRunning()
  await waiting
  await host.stopCore()
  release()
  await pending.catch(() => {})
  assert.equal(continued, false)
  assert.equal(host.core.running, false)
  assert.equal(host.core.starting, false)
})

test('a cold automatic start reports progress while preparing files and honors cancellation', async context => {
  const { host, configDir } = await setup(context)
  await host.addProfile({ content: SAMPLE_YAML })
  const next = new ProxyCenterHost({ configDir })
  let release
  next.copyGeoData = () => new Promise(resolve => { release = resolve })
  let launches = 0
  next.ensureRunning = async () => { launches++ }
  const starting = next.init({ autoStart: true })
  assert.equal((await next.status()).starting, true)
  await next.stopCore()
  release()
  await starting
  assert.equal(launches, 0)
  assert.equal((await next.status()).starting, false)
})
