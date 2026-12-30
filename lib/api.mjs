// Minimal client for mihomo's external controller (REST over loopback).
import http from 'node:http'

export function apiRequest(port, secret, method, urlPath, body, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body))
    const headers = { Accept: 'application/json' }
    if (secret) headers.Authorization = `Bearer ${secret}`
    if (payload) {
      headers['Content-Type'] = 'application/json'
      headers['Content-Length'] = String(payload.length)
    }
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method, headers, timeout: timeoutMs }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json = null
        try {
          json = text ? JSON.parse(text) : null
        } catch {}
        if (res.statusCode >= 200 && res.statusCode < 300) resolve(json ?? {})
        else {
          const error = new Error(json?.message || `mihomo API ${res.statusCode}`)
          error.status = res.statusCode
          reject(error)
        }
      })
    })
    req.on('timeout', () => req.destroy(new Error('mihomo API timeout')))
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

export async function mihomoVersion(port, secret, timeoutMs = 1500) {
  try {
    const v = await apiRequest(port, secret, 'GET', '/version', undefined, timeoutMs)
    return typeof v?.version === 'string' ? v.version : null
  } catch {
    return null
  }
}

export function lastDelay(node) {
  const history = Array.isArray(node?.history) ? node.history : []
  const last = history.length ? history[history.length - 1] : null
  return last && Number.isFinite(last.delay) ? last.delay : null
}

/** Turn mihomo's /proxies payload into the group/node shape the page draws. */
export function summarizeProxies(payload) {
  const map = payload && typeof payload.proxies === 'object' && payload.proxies ? payload.proxies : {}
  const groups = []
  for (const [name, p] of Object.entries(map)) {
    if (!p || !Array.isArray(p.all) || p.all.length === 0) continue
    if (name === 'GLOBAL') continue
    if (!['Selector', 'URLTest', 'Fallback', 'LoadBalance', 'Relay'].includes(p.type)) continue
    groups.push({
      name,
      type: p.type,
      now: typeof p.now === 'string' ? p.now : null,
      nodes: p.all.map((n) => ({ name: n, type: map[n]?.type || '', delay: lastDelay(map[n]) })),
    })
  }
  return { groups }
}
