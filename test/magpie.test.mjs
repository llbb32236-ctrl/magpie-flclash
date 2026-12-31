import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  readSettings, readProvidersFile, takeOverSettings, restoreSettings,
  setProviderProxy, restoreProviderProxy,
} from '../lib/magpie.mjs'

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-magpie-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2))
}

function freshState() {
  return { providerBackup: {}, proxyBackup: null, proxyApplied: null }
}

const MIXED = 'http://127.0.0.1:18090'

test('takeOverSettings remembers the original proxy verbatim and restores it', (t) => {
  const dir = tempDir(t)
  writeJson(path.join(dir, 'settings.json'), { proxy: 'http://127.0.0.1:7890', other: 1 })
  const state = freshState()

  takeOverSettings(dir, state, MIXED)
  assert.equal(readSettings(dir).proxy, MIXED)
  assert.deepEqual(state.proxyBackup, { had: true, value: 'http://127.0.0.1:7890' })
  assert.equal(state.proxyApplied, MIXED)
  assert.equal(readSettings(dir).other, 1)

  const result = restoreSettings(dir, state)
  assert.deepEqual(result, { restored: true, had: true, proxy: 'http://127.0.0.1:7890' })
  // the user's loopback FlClash proxy must come back exactly as it was
  assert.equal(readSettings(dir).proxy, 'http://127.0.0.1:7890')
  assert.equal(state.proxyBackup, null)
  assert.equal(state.proxyApplied, null)
})

test('takeOverSettings deletes the key on restore when settings.json had no proxy', (t) => {
  const dir = tempDir(t)
  writeJson(path.join(dir, 'settings.json'), { other: 1 })
  const state = freshState()
  takeOverSettings(dir, state, MIXED)
  assert.equal(readSettings(dir).proxy, MIXED)
  assert.deepEqual(state.proxyBackup, { had: false, value: '' })
  const result = restoreSettings(dir, state)
  assert.equal(result.restored, true)
  assert.equal('proxy' in readSettings(dir), false)
  assert.equal(readSettings(dir).other, 1)
})

test('restoreSettings never overwrites a value the user changed by hand', (t) => {
  const dir = tempDir(t)
  writeJson(path.join(dir, 'settings.json'), { proxy: 'http://127.0.0.1:7890' })
  const state = freshState()
  takeOverSettings(dir, state, MIXED)
  // user edits Magpie's proxy setting while the plugin is running
  writeJson(path.join(dir, 'settings.json'), { proxy: 'http://127.0.0.1:9999' })
  const result = restoreSettings(dir, state)
  assert.deepEqual(result, { restored: false, reason: 'changed-by-user' })
  assert.equal(readSettings(dir).proxy, 'http://127.0.0.1:9999')
  assert.equal(state.proxyBackup, null)
  assert.equal(state.proxyApplied, null)
})

test('takeOverSettings twice keeps the first original, not our own URL', (t) => {
  const dir = tempDir(t)
  writeJson(path.join(dir, 'settings.json'), { proxy: 'http://127.0.0.1:7890' })
  const state = freshState()
  takeOverSettings(dir, state, MIXED)
  takeOverSettings(dir, state, 'http://127.0.0.1:18095')
  assert.deepEqual(state.proxyBackup, { had: true, value: 'http://127.0.0.1:7890' })
  restoreSettings(dir, state)
  assert.equal(readSettings(dir).proxy, 'http://127.0.0.1:7890')
})

test('a stale backup from a crashed host is rebased on the value the user set since', (t) => {
  const dir = tempDir(t)
  writeJson(path.join(dir, 'settings.json'), { proxy: 'http://127.0.0.1:7890' })
  const state = freshState()
  takeOverSettings(dir, state, MIXED) // host "crashes" here: no restore
  writeJson(path.join(dir, 'settings.json'), { proxy: 'http://127.0.0.1:7899' }) // user changes it

  takeOverSettings(dir, state, 'http://127.0.0.1:18096')
  assert.deepEqual(state.proxyBackup, { had: true, value: 'http://127.0.0.1:7899' })
  restoreSettings(dir, state)
  assert.equal(readSettings(dir).proxy, 'http://127.0.0.1:7899')
})

test('restoreSettings without a backup or settings file is a quiet no-op', (t) => {
  const dir = tempDir(t)
  const state = freshState()
  assert.deepEqual(restoreSettings(dir, state), { restored: false, reason: 'no-backup' })

  writeJson(path.join(dir, 'settings.json'), { proxy: 'http://127.0.0.1:7890' })
  takeOverSettings(dir, state, MIXED)
  fs.rmSync(path.join(dir, 'settings.json'))
  const result = restoreSettings(dir, state)
  assert.equal(result.restored, false)
  assert.equal(result.reason, 'no-settings')
  assert.equal(state.proxyBackup, null)
})

test('setProviderProxy / restoreProviderProxy round-trip both had and missing proxy keys', (t) => {
  const dir = tempDir(t)
  writeJson(path.join(dir, 'providers.json'), {
    providers: [
      { id: 'p1', name: 'One' },
      { id: 'p2', name: 'Two', proxy: 'http://127.0.0.1:7000' },
    ],
  })
  const state = freshState()

  assert.equal(setProviderProxy(dir, state, 'p1', 'http://127.0.0.1:18100'), true)
  assert.equal(setProviderProxy(dir, state, 'p2', 'http://127.0.0.1:18101'), true)
  let providers = readProvidersFile(dir).raw.providers
  assert.equal(providers[0].proxy, 'http://127.0.0.1:18100')
  assert.equal(providers[1].proxy, 'http://127.0.0.1:18101')
  assert.deepEqual(state.providerBackup.p1, { had: false, value: '', wrote: 'http://127.0.0.1:18100' })
  assert.deepEqual(state.providerBackup.p2, { had: true, value: 'http://127.0.0.1:7000', wrote: 'http://127.0.0.1:18101' })

  restoreProviderProxy(dir, state, 'p1')
  restoreProviderProxy(dir, state, 'p2')
  providers = readProvidersFile(dir).raw.providers
  assert.equal('proxy' in providers[0], false)
  assert.equal(providers[1].proxy, 'http://127.0.0.1:7000')
  assert.deepEqual(state.providerBackup, {})
})

test('provider proxy changed by the user is left alone on restore', (t) => {
  const dir = tempDir(t)
  writeJson(path.join(dir, 'providers.json'), { providers: [{ id: 'p1', name: 'One' }] })
  const state = freshState()
  setProviderProxy(dir, state, 'p1', 'http://127.0.0.1:18100')
  // user edits the provider in Magpie
  const file = path.join(dir, 'providers.json')
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  raw.providers[0].proxy = 'http://127.0.0.1:8050'
  fs.writeFileSync(file, JSON.stringify(raw))

  restoreProviderProxy(dir, state, 'p1')
  assert.equal(readProvidersFile(dir).raw.providers[0].proxy, 'http://127.0.0.1:8050')
  assert.deepEqual(state.providerBackup, {})
})

test('a stale provider backup is rebased on the value the user set since', (t) => {
  const dir = tempDir(t)
  writeJson(path.join(dir, 'providers.json'), { providers: [{ id: 'p1', name: 'One' }] })
  const state = freshState()
  setProviderProxy(dir, state, 'p1', 'http://127.0.0.1:18100')
  // user replaces our value, then a new host applies a route again
  const file = path.join(dir, 'providers.json')
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  raw.providers[0].proxy = 'http://10.0.0.5:3128'
  fs.writeFileSync(file, JSON.stringify(raw))

  setProviderProxy(dir, state, 'p1', 'http://127.0.0.1:18101')
  assert.deepEqual(state.providerBackup.p1, { had: true, value: 'http://10.0.0.5:3128', wrote: 'http://127.0.0.1:18101' })
  restoreProviderProxy(dir, state, 'p1')
  assert.equal(readProvidersFile(dir).raw.providers[0].proxy, 'http://10.0.0.5:3128')
})

test('takeover leaves unreadable settings intact and never erases a pending backup', context => {
  const dir = tempDir(context)
  const state = freshState()
  const file = path.join(dir, 'settings.json')
  fs.writeFileSync(file, '{unfinished')
  assert.throws(() => takeOverSettings(dir, state, MIXED), /settings.json/)
  assert.equal(fs.readFileSync(file, 'utf8'), '{unfinished')
  writeJson(file, { proxy: 'old' })
  takeOverSettings(dir, state, MIXED)
  fs.writeFileSync(file, 'invalid')
  assert.throws(() => restoreSettings(dir, state), /settings.json/)
  assert.equal(state.proxyBackup.value, 'old')
})

test('backup persistence precedes takeover and concurrent edits are not overwritten', context => {
  const dir = tempDir(context)
  const state = freshState()
  const file = path.join(dir, 'settings.json')
  writeJson(file, { proxy: 'old', theme: 'light' })
  assert.throws(() => takeOverSettings(dir, state, MIXED, () => {
    assert.equal(state.proxyBackup.value, 'old')
    assert.equal(state.proxyApplied, MIXED)
    writeJson(file, { proxy: 'manual', theme: 'dark' })
  }), /变化|其他/)
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { proxy: 'manual', theme: 'dark' })
  const fileProviders = path.join(dir, 'providers.json')
  const providers = { providers: [{ id: 'source', proxy: 'old' }] }
  writeJson(fileProviders, providers)
  assert.throws(() => setProviderProxy(dir, freshState(), 'source', MIXED, () => { throw new Error('save failed') }), /save failed/)
  assert.deepEqual(JSON.parse(fs.readFileSync(fileProviders, 'utf8')), providers)
})

test('unknown provider id or broken providers.json is reported, not thrown', (t) => {
  const dir = tempDir(t)
  assert.equal(readProvidersFile(dir), null)
  assert.equal(setProviderProxy(dir, freshState(), 'nope', 'http://127.0.0.1:18100'), false)
  fs.writeFileSync(path.join(dir, 'providers.json'), '{not json')
  assert.equal(readProvidersFile(dir), null)
  fs.writeFileSync(path.join(dir, 'providers.json'), '{"providers": {}}')
  assert.equal(readProvidersFile(dir), null)
})
