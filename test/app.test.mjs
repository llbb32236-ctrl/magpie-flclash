import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ProxyCenterHost } from '../lib/app.mjs'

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

test('batch testing checks each real node exactly once and skips group targets and built-ins', async (context) => {
  const { host } = await setup(context)
  host.core.running = host.core.ready = true
  host.proxies = async () => ({ groups: [
    { nodes: [{ name: 'DIRECT' }, { name: '自动', type: 'URLTest' }, { name: '机场 01' }] },
    { nodes: [{ name: '机场 01' }, { name: '机场 02' }, { name: '套餐到期：2027-12-31' }] },
  ] })
  const calls = []
  host.testNode = async name => { calls.push(name); return { delay: 50 } }
  await host.testAllNodes()
  assert.deepEqual(calls.sort(), ['机场 01', '机场 02'])
})
