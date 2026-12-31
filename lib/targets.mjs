import { isIP } from 'node:net'

export function publicAddress(address) {
  const family = isIP(address)
  if (family === 6) {
    const canonical = new URL('https://[' + address + ']/').hostname.slice(1, -1)
    return /^[23]/.test(canonical) && !/^(?:2001:(?:0?:|db8:|1[0-9a-f]:|2[0-9a-f]:)|2002:|3fff:)/.test(canonical)
  }
  if (family !== 4) return false
  const [first, second, third] = address.split('.').map(Number)
  if ([0, 10, 127].includes(first) || first >= 224) return false
  if (first === 100 && second >= 64 && second < 128) return false
  if (first === 169 && second === 254) return false
  if (first === 172 && second >= 16 && second < 32) return false
  if (first === 192 && (second === 168 || (second === 0 && [0, 2].includes(third)) || (second === 88 && third === 99))) return false
  if (first === 198 && ([18, 19].includes(second) || (second === 51 && third === 100))) return false
  return !(first === 203 && second === 0 && third === 113)
}

export function approvedOrigins(values) {
  if (!Array.isArray(values)) return []
  const origins = new Set()
  for (const value of values) {
    try {
      const url = new URL(value)
      if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash && url.pathname === '/') {
        origins.add(url.origin)
      }
    } catch {}
  }
  return [...origins]
}

export function parseEndpoint(value, trustedOrigins = [], probe = false) {
  let url
  try { url = new URL(value) } catch { throw new Error('订阅链接格式不正确') }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('订阅链接必须是 http(s)')
  if (url.username || url.password) throw new Error('请勿在订阅地址中嵌入用户名和密码凭据')
  if (!trustedOrigins.includes(url.origin)) {
    if (!probe && url.protocol !== 'https:') throw new Error('默认仅允许 HTTPS，请将可信的 HTTP 来源加入 trustedSubscriptionOrigins')
    const name = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
    if (isIP(name) ? !publicAddress(name) : !name.includes('.') || /(?:^|\.)(localhost|local|internal|home\.arpa)$/i.test(name)) {
      throw new Error('内网订阅需在插件选项 trustedSubscriptionOrigins 中授权')
    }
  }
  return url
}
