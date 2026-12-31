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

const GROUP_TYPES = new Set(['Selector', 'URLTest', 'Fallback', 'LoadBalance', 'Relay'])
const BUILT_INS = new Set(['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE', 'GLOBAL'])

export function defaultPolicy(config) {
  for (const rule of Array.isArray(config?.rules) ? config.rules : []) {
    const match = typeof rule === 'string' && /^\s*(?:MATCH|FINAL)\s*,\s*([^,]+)/i.exec(rule)
    if (match) return match[1].trim()
  }
  return null
}

export function isNotice(name) {
  return /^[^\p{L}\p{N}]*(?:剩余流量|流量剩余|已使用流量|已用流量|总流量|流量总计|套餐总量|套餐到期(?:时间)?|到期时间|过期时间|(?:距离)?下次(?:流量)?重置(?:剩余|时间)?|流量重置(?:时间)?|traffic left|remaining traffic|traffic used|used traffic|total traffic|expir(?:e[sd]?|y)(?: date)?)(?:\s*[：:|｜]|\s+\d)/iu.test(name)
}

export function testableNodes(groups) {
  const names = new Set()
  for (const group of groups) {
    for (const node of group.nodes) {
      if (!BUILT_INS.has(node.name) && !GROUP_TYPES.has(node.type) && !isNotice(node.name)) names.add(node.name)
    }
  }
  return [...names]
}

function resolvePolicy(map, start) {
  const path = []
  let name = start
  while (name && !path.includes(name)) {
    const entry = Object.hasOwn(map, name) ? map[name] : null
    if (BUILT_INS.has(name) && name !== 'GLOBAL') {
      return { name, type: entry?.type || name, delay: null, path }
    }
    if (isNotice(name)) break
    if (!entry) {
      const members = path.length ? map[path.at(-1)]?.all : null
      if (Array.isArray(members) && members.includes(name)) return { name, type: '', delay: null, path }
      break
    }
    if (!GROUP_TYPES.has(entry.type)) {
      return { name, type: entry.type || '', delay: lastDelay(entry), path }
    }
    path.push(name)
    if (entry.type === 'LoadBalance' || entry.type === 'Relay') {
      return { name: null, type: entry.type, delay: null, path }
    }
    name = typeof entry.now === 'string' ? entry.now : null
  }
  return { name: null, type: '', delay: null, path }
}

export function summarizeProxies(payload, { mode = 'rule', ruleTarget = null } = {}) {
  const map = payload && typeof payload.proxies === 'object' && payload.proxies ? payload.proxies : {}
  if (!Object.keys(map).length) return { groups: [] }
  const groups = []
  const notices = new Set()
  for (const [name, proxy] of Object.entries(map)) {
    if (!Array.isArray(proxy?.all) || !proxy.all.length || !GROUP_TYPES.has(proxy.type)) continue
    if (name === 'GLOBAL' && mode !== 'global') continue
    const nodes = []
    for (const member of new Set(proxy.all)) {
      if (!member || typeof member !== 'string') continue
      if (isNotice(member)) {
        notices.add(member)
        continue
      }
      nodes.push({ name: member, type: map[member]?.type || '', delay: lastDelay(map[member]) })
    }
    const group = {
      name,
      type: proxy.type,
      now: typeof proxy.now === 'string' && !isNotice(proxy.now) ? proxy.now : null,
      nodes,
    }
    if (name === 'GLOBAL') groups.unshift(group)
    else groups.push(group)
  }
  const manual = groups.filter(group => group.type === 'Selector')
  const primary = (mode === 'global' && groups.find(group => group.name === 'GLOBAL'))
    || groups.find(group => group.name === ruleTarget)
    || manual.find(group => /^(?:proxy|代理|节点选择|代理选择)$/i.test(group.name))
    || manual[0] || groups[0]
  const target = mode === 'direct' ? 'DIRECT' : mode === 'global' ? 'GLOBAL' : ruleTarget || primary?.name
  return {
    groups, primaryGroup: primary?.name || null,
    current: resolvePolicy(map, target),
    notices: [...notices], nodeCount: testableNodes(groups).length,
  }
}

export function summarizeConnections(payload) {
  if (!Number.isFinite(payload?.uploadTotal) || !Number.isFinite(payload?.downloadTotal)) return null
  const connections = Array.isArray(payload.connections) ? payload.connections : []
  const grouped = new Map()
  let tcp = 0
  let udp = 0
  for (const connection of connections) {
    const network = String(connection?.metadata?.network || '').toLowerCase()
    if (network === 'tcp') tcp++
    if (network === 'udp') udp++
    const chains = Array.isArray(connection?.chains) ? connection.chains : []
    const node = isNotice(chains[0]) ? '订阅信息项' : chains[0] || '—'
    const group = chains.length > 1 ? chains.at(-1) : '—'
    const key = JSON.stringify([node, group])
    const row = grouped.get(key) || { node, group, count: 0, upload: 0, download: 0 }
    row.count++
    if (Number.isFinite(connection.upload)) row.upload += connection.upload
    if (Number.isFinite(connection.download)) row.download += connection.download
    grouped.set(key, row)
  }
  return {
    sampledAt: Date.now(), uploadTotal: payload.uploadTotal, downloadTotal: payload.downloadTotal,
    total: connections.length, tcp, udp,
    rows: [...grouped.values()].sort((first, second) => second.count - first.count),
  }
}
