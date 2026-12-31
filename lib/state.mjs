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

export function privateDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  const info = fs.lstatSync(directory)
  if (!info.isDirectory()) throw new Error('插件目录必须是普通目录')
  if (process.platform !== 'win32' && (info.mode & 0o077)) fs.chmodSync(directory, 0o700)
}

export function secureExistingFile(file) {
  const info = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!info) return false
  if (!info.isFile() || info.nlink > 1) throw new Error('敏感文件必须是独立的普通文件')
  if (process.platform !== 'win32' && (info.mode & 0o077)) fs.chmodSync(file, 0o600)
  return true
}

export function writePrivate(file, text, beforeRename) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = file + '.' + crypto.randomUUID() + '.tmp'
  try {
    fs.writeFileSync(temporary, text, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    beforeRename?.()
    fs.renameSync(temporary, file)
  } catch (error) {
    try { fs.unlinkSync(temporary) } catch {}
    throw error
  }
}

export function writeJson(file, value, beforeRename) {
  writePrivate(file, JSON.stringify(value, null, 2), beforeRename)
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

export function loadState(dataDir, { strict = false } = {}) {
  const state = defaultState()
  const file = path.join(dataDir, 'state.json')
  if (strict && !secureExistingFile(file)) return state
  const raw = readJson(file, null)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    if (strict) throw new Error('state.json 损坏或不可读，请检查文件及备份')
    return state
  }
  const settings = raw.settings && typeof raw.settings === 'object' ? raw.settings : {}
  state.settings = { ...DEFAULT_SETTINGS, ...settings }
  state.appearance = appearanceSettings(raw.appearance)
  if (typeof raw.secret === 'string' && raw.secret) state.secret = raw.secret
  state.activeProfileId = typeof raw.activeProfileId === 'string' ? raw.activeProfileId : null
  state.profiles = Array.isArray(raw.profiles)
    ? raw.profiles.filter(profile => profile && typeof profile.id === 'string' && /^[\w-]{1,128}$/.test(profile.id) && typeof profile.name === 'string')
    : []
  state.profiles = state.profiles.map(profile => ({
    ...profile,
    // Own strategy groups and the plan usage are ours; a hand-edited file
    // must not be able to put anything but plain records into them.
    customGroups: Array.isArray(profile.customGroups)
      ? profile.customGroups.filter(group => group && typeof group.id === 'string' && typeof group.name === 'string' && typeof group.kind === 'string')
      : [],
    userInfo: profile.userInfo && typeof profile.userInfo === 'object' && !Array.isArray(profile.userInfo) ? profile.userInfo : null,
    manualTotal: Number.isSafeInteger(profile.manualTotal) && profile.manualTotal >= 0 ? profile.manualTotal : undefined,
  }))
  state.selection = raw.selection && typeof raw.selection === 'object' && !Array.isArray(raw.selection) ? raw.selection : {}
  state.providerRoutes = raw.providerRoutes && typeof raw.providerRoutes === 'object' ? raw.providerRoutes : {}
  state.providerBackup = raw.providerBackup && typeof raw.providerBackup === 'object' ? raw.providerBackup : {}
  state.proxyBackup = raw.proxyBackup && typeof raw.proxyBackup === 'object' ? raw.proxyBackup : null
  state.proxyApplied = typeof raw.proxyApplied === 'string' ? raw.proxyApplied : null
  if (!state.profiles.some((p) => p.id === state.activeProfileId)) state.activeProfileId = null
  if (!['rule', 'global', 'direct'].includes(state.settings.mode)) state.settings.mode = 'rule'
  for (const key of ['mixedPort', 'controllerPort']) {
    const port = state.settings[key]
    if (!Number.isInteger(port) || port < 1024 || port > 65535) state.settings[key] = DEFAULT_SETTINGS[key]
  }
  for (const key of ['takeOverMagpie', 'autoStart']) {
    if (typeof state.settings[key] !== 'boolean') state.settings[key] = false
  }
  return state
}

export function saveState(dataDir, state) {
  writeJson(path.join(dataDir, 'state.json'), state)
}
