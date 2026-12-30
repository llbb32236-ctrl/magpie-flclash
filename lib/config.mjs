// Build the mihomo runtime config from a subscription profile.
//
// A subscription is untrusted input: it may try to open TUN, bind public
// ports, replace the external controller or attach arbitrary listeners. We
// strip every such key and force our own loopback-only values afterwards.
export const STRIPPED_KEYS = [
  'tun', 'port', 'socks-port', 'redir-port', 'tproxy-port', 'mixed-port',
  'external-controller', 'external-controller-tls', 'external-controller-unix',
  'external-controller-pipe', 'external-ui', 'listeners', 'dns-hijack',
  'interface-name', 'routing-mark', 'iptables', 'ebpf', 'auto-redir',
  'auto-route', 'auto-detect-interface',
  'geox-url',
]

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
    if (!Number.isInteger(port) || port < 1024 || port > 65535) continue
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

export function buildMihomoConfig(profileData, { mode = 'rule', mixedPort, controllerPort, secret, listeners = [] } = {}) {
  const source = structuredClone(profileData && typeof profileData === 'object' ? profileData : {})
  for (const key of STRIPPED_KEYS) delete source[key]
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
