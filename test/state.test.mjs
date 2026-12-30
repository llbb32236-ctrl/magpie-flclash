import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  magpieConfigDir, readJson, writeJson, defaultState, loadState, saveState,
  DEFAULT_SETTINGS, DATA_DIR_NAME,
} from '../lib/state.mjs'

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-state-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('magpieConfigDir prefers MAGPIE_CONFIG_DIR, then XDG_CONFIG_HOME, then ~/.config', () => {
  assert.equal(magpieConfigDir({ MAGPIE_CONFIG_DIR: '/cfg/magpie', XDG_CONFIG_HOME: '/xdg' }, 'linux'), '/cfg/magpie')
  assert.equal(magpieConfigDir({ XDG_CONFIG_HOME: '/config' }, 'linux'), path.join('/config', 'magpie'))
  assert.equal(magpieConfigDir({ HOME: '/home/u' }, 'linux'), path.join('/home/u', '.config', 'magpie'))
})

test('defaultState carries a random secret and expected defaults', () => {
  const a = defaultState()
  const b = defaultState()
  assert.match(a.secret, /^[0-9a-f]{36}$/)
  assert.notEqual(a.secret, b.secret)
  assert.deepEqual(a.settings, DEFAULT_SETTINGS)
  assert.equal(a.settings.mixedPort, 18090)
  assert.equal(a.settings.controllerPort, 18091)
  assert.equal(a.activeProfileId, null)
  assert.deepEqual(a.profiles, [])
})

test('loadState returns defaults for a missing or broken state file', (t) => {
  const dir = tempDir(t)
  const fresh = loadState(path.join(dir, 'missing'))
  assert.equal(fresh.version, 1)
  assert.equal(fresh.profiles.length, 0)

  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'state.json'), '{broken')
  assert.equal(loadState(dir).profiles.length, 0)
})

test('appearance defaults apply to v1.0 state and reject arbitrary theme values', (context) => {
  const dir = tempDir(context)
  const oldState = { secret: 'keep', profiles: [{ id: 'a1', name: 'A1' }], activeProfileId: 'a1', selection: { PROXY: 'Tokyo' } }
  writeJson(path.join(dir, 'state.json'), oldState)
  const migrated = loadState(dir)
  assert.deepEqual(migrated.appearance, { theme: 'system', accent: 'coral' })
  assert.equal(migrated.activeProfileId, 'a1')
  assert.deepEqual(migrated.selection, oldState.selection)
  writeJson(path.join(dir, 'state.json'), { ...oldState, appearance: { theme: 'unlisted', accent: 'url(fake)' } })
  assert.deepEqual(loadState(dir).appearance, migrated.appearance)
})

test('loadState sanitizes a hand-edited state file', (t) => {
  const dir = tempDir(t)
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
    secret: 'kept-secret',
    activeProfileId: 'ghost',
    settings: { mode: 'nonsense', mixedPort: 19000 },
    profiles: [{ id: 'p1', name: 'One' }, { id: 5, name: 'bad' }, null],
    providerRoutes: { a: { node: 'X', port: 18100 } },
    selection: { PROXY: 'A' },
  }))
  const state = loadState(dir)
  assert.equal(state.secret, 'kept-secret')
  assert.equal(state.settings.mode, 'rule') // invalid mode falls back
  assert.equal(state.settings.mixedPort, 19000) // valid override kept
  assert.equal(state.settings.controllerPort, DEFAULT_SETTINGS.controllerPort)
  assert.equal(state.profiles.length, 1)
  assert.equal(state.activeProfileId, null) // not among profiles
  assert.deepEqual(state.selection, { PROXY: 'A' })
  assert.equal(state.providerRoutes.a.port, 18100)
})

test('saveState / loadState round-trip through an atomic write with no temp file left', (t) => {
  const dir = path.join(tempDir(t), DATA_DIR_NAME)
  const state = defaultState()
  state.profiles.push({ id: 'p1', name: 'One', type: 'url', url: 'https://e/x', proxyCount: 2, groupCount: 1 })
  state.activeProfileId = 'p1'
  state.settings.mode = 'global'
  saveState(dir, state)
  const back = loadState(dir)
  assert.equal(back.activeProfileId, 'p1')
  assert.equal(back.profiles[0].url, 'https://e/x')
  assert.equal(back.settings.mode, 'global')
  assert.equal(back.secret, state.secret)
  assert.deepEqual(fs.readdirSync(dir), ['state.json'])
})

test('readJson strips a BOM and falls back on bad input; writeJson creates directories', (t) => {
  const dir = tempDir(t)
  const file = path.join(dir, 'nested', 'deep', 'a.json')
  writeJson(file, { ok: 1 })
  assert.deepEqual(readJson(file, null), { ok: 1 })
  fs.writeFileSync(file, '\uFEFF{"bom":true}')
  assert.deepEqual(readJson(file, null), { bom: true })
  fs.writeFileSync(file, 'nope')
  assert.deepEqual(readJson(file, { fallback: true }), { fallback: true })
  assert.equal(readJson(path.join(dir, 'missing.json'), 'fb'), 'fb')
})
