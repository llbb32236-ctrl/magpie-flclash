// Subscription download + validation. Accepts Clash YAML, or base64 of it.
import { load as parseYaml } from './js-yaml.mjs'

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
  if (/^\s*</.test(text)) throw new Error('返回的是 HTML 页面，订阅链接可能已失效或需要登录')
  let data
  try {
    data = parseYaml(text)
  } catch (error) {
    throw new Error(`YAML 解析失败：${error?.message || error}`)
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('配置必须是一个 YAML 对象')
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

export async function fetchSubscription(url, { fetchImpl = globalThis.fetch, timeoutMs = 30000 } = {}) {
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('订阅链接格式不正确')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('订阅链接必须是 http(s)')
  let response
  try {
    response = await fetchImpl(parsed, {
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        // Most airports only hand out a real Clash profile to a Clash-family UA.
        'user-agent': 'clash-verge/v1.7.7',
        accept: 'text/yaml, application/yaml, text/plain, */*',
      },
    })
  } catch (error) {
    throw new Error(`订阅下载失败：${error?.message || error}`)
  }
  if (!response || !response.ok) throw new Error(`订阅下载失败：HTTP ${response ? response.status : '无响应'}`)
  const text = await response.text()
  if (!text.trim()) throw new Error('订阅返回了空内容')
  return decodeMaybeBase64(text) ?? text
}
