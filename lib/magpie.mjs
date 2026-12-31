// Surgical edits to Magpie's own settings.json / providers.json. Every value
// we overwrite is remembered verbatim (including whether the key existed at
// all) and only restored when the current value is still the one we wrote.
import path from 'node:path'
import fs from 'node:fs'
import { readJson, writeJson } from './state.mjs'

function readSource(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw new Error(path.basename(file) + ' 读取失败，保留原文件')
  }
}

function readForUpdate(file) {
  const source = readSource(file)
  if (source === null) return { file, source, raw: {} }
  let raw
  try { raw = JSON.parse(source.replace(/^\uFEFF/, '')) } catch {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(path.basename(file) + ' 格式错误，保留原文件')
  }
  return { file, source, raw }
}

function writeIfUnchanged({ file, source, raw }) {
  writeJson(file, raw, () => {
    if (readSource(file) !== source) throw new Error(path.basename(file) + ' 已有其他修改，请重试')
  })
}

export function readSettings(cfgDir) {
  const value = readJson(path.join(cfgDir, 'settings.json'), {})
  return value && typeof value === 'object' ? value : {}
}

export function readProvidersFile(cfgDir) {
  try {
    const record = readForUpdate(path.join(cfgDir, 'providers.json'))
    return Array.isArray(record.raw.providers) ? record : null
  } catch {
    return null
  }
}

/** Point Magpie's global proxy at our local mixed port, remembering the original. */
export function takeOverSettings(cfgDir, state, proxyUrl, persist) {
  const record = readForUpdate(path.join(cfgDir, 'settings.json'))
  const settings = record.raw
  // A backup left over from a host that died without restoring: if the value
  // in settings.json is no longer the one we wrote, the user changed it in the
  // meantime, so that value is the new original to remember.
  if (state.proxyBackup && state.proxyApplied) {
    const current = typeof settings.proxy === 'string' ? settings.proxy : ''
    if (current !== state.proxyApplied) {
      state.proxyBackup = null
      state.proxyApplied = null
    }
  }
  if (!state.proxyBackup) {
    const had = Object.prototype.hasOwnProperty.call(settings, 'proxy')
    state.proxyBackup = { had, value: had ? settings.proxy : '' }
  }
  state.proxyApplied = proxyUrl
  if (settings.proxy !== proxyUrl) {
    persist?.()
    settings.proxy = proxyUrl
    writeIfUnchanged(record)
  }
  return state.proxyBackup
}

/**
 * Put the original `proxy` back. Only touches settings.json when its current
 * value is exactly the URL this install wrote; a value the user changed by
 * hand is never overwritten (the backup is simply dropped).
 */
export function restoreSettings(cfgDir, state) {
  const backup = state.proxyBackup
  if (!backup) return { restored: false, reason: 'no-backup' }
  const record = readForUpdate(path.join(cfgDir, 'settings.json'))
  const settings = record.raw
  if (record.source === null) {
    state.proxyBackup = null
    state.proxyApplied = null
    return { restored: false, reason: 'no-settings' }
  }
  const current = typeof settings.proxy === 'string' ? settings.proxy : ''
  if (!state.proxyApplied || current !== state.proxyApplied) {
    state.proxyBackup = null
    state.proxyApplied = null
    return { restored: false, reason: 'changed-by-user' }
  }
  if (backup.had) settings.proxy = backup.value
  else delete settings.proxy
  writeIfUnchanged(record)
  state.proxyBackup = null
  state.proxyApplied = null
  return { restored: true, had: backup.had, proxy: backup.had ? backup.value : '' }
}

/**
 * Point one provider in providers.json at a dedicated local listener. The
 * provider's previous `proxy` (and whether the key existed) is kept in
 * state.providerBackup[id].
 */
export function setProviderProxy(cfgDir, state, providerId, url, persist) {
  const pf = readProvidersFile(cfgDir)
  if (!pf) return false
  const id = String(providerId)
  if (['__proto__', 'constructor', 'prototype'].includes(id)) return false
  const provider = pf.raw.providers.find((p) => p && String(p.id) === id)
  if (!provider) return false
  // Same rule as takeOverSettings: a stale backup whose written value is gone
  // means the user changed this provider by hand; remember the new value.
  const stale = state.providerBackup[id]
  if (stale && stale.wrote) {
    const current = typeof provider.proxy === 'string' ? provider.proxy : ''
    if (current !== stale.wrote) delete state.providerBackup[id]
  }
  if (!state.providerBackup[id]) {
    const had = Object.prototype.hasOwnProperty.call(provider, 'proxy')
    state.providerBackup[id] = { had, value: had ? provider.proxy : '' }
  }
  state.providerBackup[id].wrote = url
  if (provider.proxy !== url) {
    persist?.()
    provider.proxy = url
    writeIfUnchanged(pf)
  }
  return true
}

export function restoreProviderProxy(cfgDir, state, providerId) {
  const id = String(providerId)
  const backup = Object.hasOwn(state.providerBackup, id) ? state.providerBackup[id] : null
  if (!backup) return false
  const pf = readProvidersFile(cfgDir)
  if (!pf) return false
  const provider = pf.raw.providers.find(item => item && String(item.id) === id)
  if (provider) {
    const current = typeof provider.proxy === 'string' ? provider.proxy : ''
    if (backup.wrote && current === backup.wrote) {
      if (backup.had) provider.proxy = backup.value
      else delete provider.proxy
      writeIfUnchanged(pf)
    }
  }
  delete state.providerBackup[id]
  return true
}
