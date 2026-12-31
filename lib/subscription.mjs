// Subscription download + validation. Accepts Clash YAML, or base64 of it.
import { load as parseYaml } from './js-yaml.mjs'
import { parseEndpoint } from './targets.mjs'
import { readUserInfo } from './quota.mjs'

const MAX_BYTES = 8 * 1024 * 1024

function checkStructure(root) {
  const parents = new Set()
  let budget = 24 * 1024 * 1024
  let nodes = 0
  function visit(value) {
    budget -= typeof value === 'string' ? value.length + 2 : 8
    if (++nodes > 350000 || budget < 0 || parents.size > 80) throw new Error('配置结构过大或嵌套过深')
    if (!value || typeof value !== 'object') return
    if (parents.has(value)) throw new Error('配置存在循环引用')
    parents.add(value)
    for (const key of Object.keys(value)) {
      budget -= key.length + 4
      visit(value[key])
    }
    parents.delete(value)
  }
  visit(root)
}

export function decodeMaybeBase64(text) {
  const trimmed = String(text || '').trim()
  if (trimmed.length < 40 || !/^[A-Za-z0-9+/=_\-\s]+$/.test(trimmed)) return null
  try {
    const normalized = trimmed.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '')
    const decoded = Buffer.from(normalized, 'base64').toString('utf8')
    if (decoded.includes(':') && /(proxies|proxy-groups|proxy-providers)\s*:/.test(decoded)) return decoded
  } catch {}
  return null
}

/** Parse and sanity-check a Clash/mihomo profile; returns counts for the UI. */
export function analyzeProfile(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('配置内容为空')
  if (Buffer.byteLength(text) > MAX_BYTES) throw new Error('配置过大，最大 8 MiB')
  if (/^\s*</.test(text)) throw new Error('返回的是 HTML 页面，订阅链接可能已失效或需要登录')
  let data
  try {
    data = parseYaml(text, { maxDepth: 80, maxTotalMergeKeys: 10000 })
  } catch (error) {
    const line = Number.isInteger(error?.mark?.line) ? '（第 ' + (error.mark.line + 1) + ' 行）' : ''
    throw new Error('YAML 解析失败' + line + '，请检查配置格式')
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('配置必须是一个 YAML 对象')
  checkStructure(data)
  const proxies = Array.isArray(data.proxies) ? data.proxies : []
  const groups = Array.isArray(data['proxy-groups']) ? data['proxy-groups'] : []
  const providers = data['proxy-providers'] && typeof data['proxy-providers'] === 'object' ? Object.keys(data['proxy-providers']) : []
  if (proxies.length === 0 && groups.length === 0 && providers.length === 0) {
    throw new Error('配置里没有 proxies / proxy-groups / proxy-providers')
  }
  for (const proxy of proxies) {
    if (!proxy || typeof proxy !== 'object' || typeof proxy.name !== 'string' || !proxy.name.trim()) {
      throw new Error('proxies 中存在缺少 name 的节点')
    }
  }
  return { data, proxyCount: proxies.length, groupCount: groups.length, providerCount: providers.length }
}

export async function fetchSubscription(url, { fetchImpl, timeoutMs = 30000, trustedOrigins = [], maxBytes = MAX_BYTES, onInfo } = {}) {
  let parsed = parseEndpoint(url, trustedOrigins)
  const { requestSubscription, boundedText } = await import('./download.mjs')
  const download = fetchImpl || requestSubscription
  const signal = AbortSignal.timeout(timeoutMs)
  const headers = { 'user-agent': 'clash-verge/v1.7.7', accept: 'text/yaml, application/yaml, text/plain, */*', 'accept-encoding': 'identity' }
  for (let hop = 0; hop <= 5; hop++) {
    let response
    try {
      response = await download(parsed, { redirect: 'manual', headers, signal, trusted: trustedOrigins.includes(parsed.origin) })
    } catch (error) {
      if (signal.aborted) throw new Error('订阅下载失败：连接超时')
      if (error?.message === '订阅解析到非公网地址') throw new Error('订阅下载失败：内网来源需要管理员授权')
      const reason = /^[A-Z0-9_]{2,40}$/.test(error?.code) ? error.code : '请检查网络及证书'
      throw new Error('订阅下载失败：' + reason)
    }
    if ([301, 302, 303, 307, 308].includes(response?.status)) {
      const location = response.headers?.get('location')
      response.body?.destroy?.()
      if (!location || hop === 5) throw new Error('订阅重定向无效或次数过多')
      let next
      try { next = new URL(location, parsed) } catch { throw new Error('订阅重定向地址无效') }
      if (parsed.protocol === 'https:' && next.protocol !== 'https:') throw new Error('订阅重定向不允许降低 HTTPS 保护')
      parsed = parseEndpoint(next, trustedOrigins)
      continue
    }
    if (!response?.ok) {
      response?.body?.destroy?.()
      throw new Error('订阅下载失败：HTTP ' + (response?.status || '无响应'))
    }
    let text
    try { text = await boundedText(response, maxBytes) } catch (error) {
      if (signal.aborted) throw new Error('订阅下载失败：读取超时')
      if (error?.code === 'ERR_BUFFER_TOO_LARGE' || error?.message === '订阅返回内容过大') throw new Error('订阅返回内容过大')
      throw new Error('订阅下载失败：响应不完整或压缩内容无效')
    }
    if (!text.trim()) throw new Error('订阅返回了空内容')
    onInfo?.(readUserInfo(response.headers?.get('subscription-userinfo')))
    return decodeMaybeBase64(text) ?? text
  }
}
