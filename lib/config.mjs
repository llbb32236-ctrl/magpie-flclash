import { parseEndpoint } from './targets.mjs'

const ROUTING_KEYS = [
  'proxies', 'proxy-groups', 'proxy-providers', 'rules', 'rule-providers', 'sub-rules',
  'dns', 'hosts', 'sniffer', 'profile', 'ipv6', 'unified-delay', 'tcp-concurrent',
  'find-process-mode', 'global-client-fingerprint', 'keep-alive-interval', 'keep-alive-idle',
  'disable-keep-alive', 'geodata-mode', 'geodata-loader', 'geosite-matcher', 'global-ua',
]

function providerPathAllowed(value) {
  if (typeof value !== 'string' || !value || /[\\:\x00-\x1F]/.test(value)) return false
  const parts = value.replace(/^\.\//, '').split('/')
  if (parts.some(part => !part || part.startsWith('.') || /[. ]$/.test(part))) return false
  if (/^(?:core|runtime|profiles|state\.json|core-info\.json|core\.pid|geosite\.dat|geoip\.(?:dat|metadb)|asn\.mmdb)$/i.test(parts[0])) return false
  return parts.length > 1 || /\.(?:ya?ml|txt|list|mrs|rules)$/i.test(parts[0])
}

export function validateResources(data, trustedOrigins = []) {
  for (const key of ['proxy-providers', 'rule-providers']) {
    const collection = data?.[key]
    if (collection == null) continue
    if (typeof collection !== 'object' || Array.isArray(collection)) throw new Error('订阅提供方格式不正确')
    for (const provider of Object.values(collection)) {
      if (!provider || typeof provider !== 'object') throw new Error('订阅提供方格式不正确')
      if (provider.type === 'http' || provider.url) parseEndpoint(provider.url, trustedOrigins)
      if (provider.path != null && !providerPathAllowed(provider.path)) throw new Error('规则或节点提供方的文件路径不安全')
      if (provider['health-check']?.url) parseEndpoint(provider['health-check'].url, trustedOrigins, true)
    }
  }
  for (const group of Array.isArray(data?.['proxy-groups']) ? data['proxy-groups'] : []) {
    if (group?.url) parseEndpoint(group.url, trustedOrigins, true)
  }
}

/**
 * Per-provider listeners: one loopback mixed port pinned to a proxy node.
 * When `known` (the active profile's proxy/group names) is given, routes whose
 * node is not in it are left out: mihomo would refuse a listener naming a
 * proxy that does not exist.
 */
export function buildListeners(providerRoutes, known = null) {
  const listeners = []
  for (const [id, route] of Object.entries(providerRoutes || {})) {
    if (!route || typeof route.node !== 'string' || !route.node) continue
    if (known && !known.has(route.node)) continue
    const port = Number(route.port)
    if (!Number.isInteger(port) || port < 18100 || port >= 18200) continue
    listeners.push({
      name: 'pc-' + String(id).replace(/[^a-zA-Z0-9_-]/g, '_'),
      type: 'mixed',
      port,
      listen: '127.0.0.1',
      proxy: route.node,
    })
  }
  return listeners
}

export function buildMihomoConfig(profileData, { mode = 'rule', mixedPort, controllerPort, secret, listeners = [], trustedOrigins = [] } = {}) {
  const source = {}
  for (const key of ROUTING_KEYS) {
    if (Object.hasOwn(profileData || {}, key)) source[key] = profileData[key]
  }
  validateResources(source, trustedOrigins)
  if (listeners.length > 0) source.listeners = listeners.map((l) => ({ ...l }))
  // `dns.listen` would open a DNS server on the given address; keep the rest
  // of the subscription's resolver settings but never its listen address.
  if (source.dns && typeof source.dns === 'object' && !Array.isArray(source.dns)) {
    const dns = { ...source.dns }
    delete dns.listen
    source.dns = dns
  }

  source['mixed-port'] = mixedPort
  source['allow-lan'] = false
  source['bind-address'] = '127.0.0.1'
  source['mode'] = ['rule', 'global', 'direct'].includes(mode) ? mode : 'rule'
  source['log-level'] = 'info'
  source['external-controller'] = `127.0.0.1:${controllerPort}`
  source['secret'] = secret
  source['geo-auto-update'] = false

  const proxies = Array.isArray(source.proxies) ? source.proxies : []
  const providerNames = source['proxy-providers'] && typeof source['proxy-providers'] === 'object' ? Object.keys(source['proxy-providers']) : []
  const groups = Array.isArray(source['proxy-groups']) ? source['proxy-groups'] : []
  const names = proxies.map((p) => p?.name).filter((n) => typeof n === 'string' && n)

  if (groups.length === 0) {
    if (names.length > 0) source['proxy-groups'] = [{ name: 'PROXY', type: 'select', proxies: [...names, 'DIRECT'] }]
    else if (providerNames.length > 0) source['proxy-groups'] = [{ name: 'PROXY', type: 'select', use: providerNames }]
  }

  const finalGroups = Array.isArray(source['proxy-groups']) ? source['proxy-groups'] : []
  const groupNames = finalGroups.map((g) => g?.name).filter((n) => typeof n === 'string' && n)
  const target = groupNames.includes('PROXY') ? 'PROXY' : (groupNames[0] || 'DIRECT')
  const rules = Array.isArray(source.rules) ? source.rules.filter((r) => typeof r === 'string' && r.trim()) : []

  if (rules.length === 0) {
    source.rules = target !== 'DIRECT'
      ? ['GEOSITE,private,DIRECT', 'GEOSITE,cn,DIRECT', `MATCH,${target}`]
      : ['MATCH,DIRECT']
  } else {
    source.rules = rules
  }
  return source
}
