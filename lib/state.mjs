// Persistent state for the plugin. Everything mutable lives in one JSON file
// under <magpie config>/proxy-center/state.json and is written atomically.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

export const DATA_DIR_NAME = 'proxy-center'
export const PACKAGE_NAME = 'magpie-proxy-center'

export function appearanceSettings(input = {}) {
  return {
    theme: ['system', 'light', 'dark'].includes(input?.theme) ? input.theme : 'system',
    accent: ['coral', 'blue', 'jade', 'violet'].includes(input?.accent) ? input.accent : 'coral',
  }
}

export const DEFAULT_SETTINGS = {
  autoStart: true,
  takeOverMagpie: true,
  mode: 'rule',
  delayTestUrl: 'https://www.gstatic.com/generate_204',
  mixedPort: 18090,
  controllerPort: 18091,
  corePath: '',
}

/** Magpie's config directory on this machine (container: XDG_CONFIG_HOME=/config). */
export function magpieConfigDir(env = process.env, platform = process.platform) {
  if (env.MAGPIE_CONFIG_DIR) return env.MAGPIE_CONFIG_DIR
  if (env.XDG_CONFIG_HOME) return path.join(env.XDG_CONFIG_HOME, 'magpie')
  const home = env.HOME || os.homedir()
  return path.join(home, '.config', 'magpie')
}

export function readJson(file, fallback) {
  try {
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 })
  fs.renameSync(tmp, file)
}

export function defaultState() {
  return {
    version: 1,
    secret: crypto.randomBytes(18).toString('hex'),
    settings: { ...DEFAULT_SETTINGS },
    appearance: appearanceSettings(),
    activeProfileId: null,
    profiles: [],
    selection: {},
    providerRoutes: {},
    providerBackup: {},
    proxyBackup: null,
    proxyApplied: null,
  }
}

export function loadState(dataDir) {
  const state = defaultState()
  const raw = readJson(path.join(dataDir, 'state.json'), null)
  if (!raw || typeof raw !== 'object') return state
  const settings = raw.settings && typeof raw.settings === 'object' ? raw.settings : {}
  state.settings = { ...DEFAULT_SETTINGS, ...settings }
  state.appearance = appearanceSettings(raw.appearance)
  if (typeof raw.secret === 'string' && raw.secret) state.secret = raw.secret
  state.activeProfileId = typeof raw.activeProfileId === 'string' ? raw.activeProfileId : null
  state.profiles = Array.isArray(raw.profiles)
    ? raw.profiles.filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string')
    : []
  state.selection = raw.selection && typeof raw.selection === 'object' && !Array.isArray(raw.selection) ? raw.selection : {}
  state.providerRoutes = raw.providerRoutes && typeof raw.providerRoutes === 'object' ? raw.providerRoutes : {}
  state.providerBackup = raw.providerBackup && typeof raw.providerBackup === 'object' ? raw.providerBackup : {}
  state.proxyBackup = raw.proxyBackup && typeof raw.proxyBackup === 'object' ? raw.proxyBackup : null
  state.proxyApplied = typeof raw.proxyApplied === 'string' ? raw.proxyApplied : null
  if (!state.profiles.some((p) => p.id === state.activeProfileId)) state.activeProfileId = null
  if (!['rule', 'global', 'direct'].includes(state.settings.mode)) state.settings.mode = 'rule'
  return state
}

export function saveState(dataDir, state) {
  writeJson(path.join(dataDir, 'state.json'), state)
}
