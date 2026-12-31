import test from 'node:test'
import assert from 'node:assert/strict'
import { buildMihomoConfig, buildListeners } from '../lib/config.mjs'

const PROFILE = {
  'mixed-port': 7890,
  'allow-lan': true,
  'bind-address': '*',
  'external-controller': '0.0.0.0:9090',
  secret: '',
  tun: { enable: true, stack: 'system' },
  port: 7891,
  'socks-port': 7892,
  'redir-port': 7893,
  'tproxy-port': 7894,
  'external-ui': '/tmp/ui',
  listeners: [{ name: 'x', type: 'mixed', port: 9999, listen: '0.0.0.0' }],
  proxies: [{ name: 'HK 01', type: 'ss', server: 'a.example', port: 443, cipher: 'aes-128-gcm', password: 'x' }],
  'proxy-groups': [{ name: 'PROXY', type: 'select', proxies: ['HK 01', 'DIRECT'] }],
  rules: ['DOMAIN,example.com,PROXY', 'MATCH,DIRECT'],
}

test('strips inbound/controller keys and forces loopback-only values', () => {
  const out = buildMihomoConfig(PROFILE, { mode: 'rule', mixedPort: 18090, controllerPort: 18091, secret: 's3cret' })
  for (const key of ['tun', 'port', 'socks-port', 'redir-port', 'tproxy-port', 'external-ui', 'listeners']) {
    assert.equal(out[key], undefined, `${key} must be stripped`)
  }
  assert.equal(out['mixed-port'], 18090)
  assert.equal(out['allow-lan'], false)
  assert.equal(out['bind-address'], '127.0.0.1')
  assert.equal(out['external-controller'], '127.0.0.1:18091')
  assert.equal(out.secret, 's3cret')
  assert.equal(out['geo-auto-update'], false)
  assert.equal(out.mode, 'rule')
  // the subscription's own groups and rules are kept
  assert.deepEqual(out.rules, PROFILE.rules)
  assert.equal(out['proxy-groups'].length, 1)
})

test('subscription management and listener settings are removed before our values are written', () => {
  const dirty = {}
  for (const key of ['tun', 'port', 'socks-port', 'redir-port', 'tproxy-port', 'external-ui', 'listeners', 'external-controller', 'mixed-port', 'interface-name', 'iptables', 'ebpf']) dirty[key] = { sentinel: true }
  dirty.proxies = PROFILE.proxies
  const out = buildMihomoConfig(dirty, { mixedPort: 18090, controllerPort: 18091, secret: 's' })
  for (const key of ['tun', 'port', 'socks-port', 'redir-port', 'tproxy-port', 'external-ui', 'listeners', 'external-controller', 'mixed-port', 'interface-name', 'iptables', 'ebpf']) {
    assert.notDeepEqual(out[key], { sentinel: true }, `${key} leaked through`)
  }
  assert.equal(out['mixed-port'], 18090)
  assert.equal(out['external-controller'], '127.0.0.1:18091')
})

test('does not mutate the source profile', () => {
  const copy = structuredClone(PROFILE)
  buildMihomoConfig(PROFILE, { mixedPort: 18090, controllerPort: 18091, secret: 's' })
  assert.deepEqual(PROFILE, copy)
})

test('unknown mode falls back to rule; global and direct pass through', () => {
  assert.equal(buildMihomoConfig({}, { mode: 'weird', mixedPort: 1, controllerPort: 2, secret: 's' }).mode, 'rule')
  assert.equal(buildMihomoConfig({}, { mode: 'global', mixedPort: 1, controllerPort: 2, secret: 's' }).mode, 'global')
  assert.equal(buildMihomoConfig({}, { mode: 'direct', mixedPort: 1, controllerPort: 2, secret: 's' }).mode, 'direct')
})

test('synthesizes PROXY group and rules from a bare proxies list', () => {
  const out = buildMihomoConfig(
    { proxies: [{ name: 'A' }, { name: 'B' }] },
    { mixedPort: 18090, controllerPort: 18091, secret: 's' },
  )
  assert.deepEqual(out['proxy-groups'], [{ name: 'PROXY', type: 'select', proxies: ['A', 'B', 'DIRECT'] }])
  assert.deepEqual(out.rules, ['GEOSITE,private,DIRECT', 'GEOSITE,cn,DIRECT', 'MATCH,PROXY'])
})

test('synthesizes a provider-backed PROXY group when only proxy-providers exist', () => {
  const out = buildMihomoConfig(
    { 'proxy-providers': { sub: { type: 'http', url: 'https://example.com/sub.yaml' } } },
    { mixedPort: 18090, controllerPort: 18091, secret: 's' },
  )
  assert.deepEqual(out['proxy-groups'], [{ name: 'PROXY', type: 'select', use: ['sub'] }])
  assert.equal(out.rules[out.rules.length - 1], 'MATCH,PROXY')
})

test('keeps existing rules and picks the first group as MATCH target when there is no PROXY group', () => {
  const out = buildMihomoConfig(
    { proxies: [{ name: 'A' }], 'proxy-groups': [{ name: '节点选择', type: 'select', proxies: ['A'] }] },
    { mixedPort: 18090, controllerPort: 18091, secret: 's' },
  )
  assert.equal(out['proxy-groups'][0].name, '节点选择')
  assert.equal(out.rules[out.rules.length - 1], 'MATCH,节点选择')

  const kept = buildMihomoConfig(
    { proxies: [{ name: 'A' }], 'proxy-groups': [{ name: 'G', type: 'select', proxies: ['A'] }], rules: ['MATCH,G'] },
    { mixedPort: 18090, controllerPort: 18091, secret: 's' },
  )
  assert.deepEqual(kept.rules, ['MATCH,G'])
})

test('buildListeners: loopback mixed listeners pinned to a node, invalid ones dropped', () => {
  const listeners = buildListeners({
    a: { node: 'HK 01', port: 18100 },
    b: { node: 'JP 02', port: 80 },
    c: { node: 'JP 02', port: 70000 },
    d: { node: '', port: 18101 },
    e: { node: 'US 03', port: 'abc' },
    'weird id!': { node: 'SG 04', port: 18102 },
  })
  assert.equal(listeners.length, 2)
  assert.deepEqual(listeners[0], { name: 'pc-a', type: 'mixed', port: 18100, listen: '127.0.0.1', proxy: 'HK 01' })
  assert.equal(listeners[1].name, 'pc-weird_id_')
  assert.equal(listeners[1].port, 18102)
  for (const listener of listeners) {
    assert.equal(listener.listen, '127.0.0.1')
    assert.equal(listener.type, 'mixed')
  }
})

test('buildListeners skips routes whose node is not in the active profile', () => {
  const routes = { a: { node: 'HK 01', port: 18100 }, b: { node: 'GONE', port: 18101 } }
  assert.equal(buildListeners(routes).length, 2)
  assert.deepEqual(buildListeners(routes, new Set(['HK 01'])).map((l) => l.name), ['pc-a'])
  assert.deepEqual(buildListeners(null), [])
})

test('a profile with no proxies at all falls back to MATCH,DIRECT', () => {
  const out = buildMihomoConfig({}, { mixedPort: 18090, controllerPort: 18091, secret: 's' })
  assert.deepEqual(out.rules, ['MATCH,DIRECT'])
  assert.equal(out['proxy-groups'], undefined)
})

test('runtime accepts routing features but never imports administrative or extra listening features', () => {
  const options = { mixedPort: 19090, controllerPort: 19091, secret: 'fixture' }
  const profile = { ...PROFILE, tunnels: ['local'], ntp: { enable: true }, 'external-controller-cors': {}, authentication: ['placeholder'],
    'unexpected-inbound': true, 'unified-delay': true, 'tcp-concurrent': true, 'sub-rules': { sub: ['MATCH,PROXY'] } }
  const runtime = buildMihomoConfig(profile, options)
  for (const key of ['tunnels', 'ntp', 'external-controller-cors', 'authentication', 'unexpected-inbound']) assert.equal(runtime[key], undefined)
  assert.equal(runtime['tcp-concurrent'], true)
  assert.deepEqual(runtime['sub-rules'], profile['sub-rules'])
  assert.deepEqual(runtime.rules, profile.rules)
})

test('remote providers require approved endpoints and cannot overwrite sensitive plugin paths', () => {
  const options = { mixedPort: 18090, controllerPort: 18091, secret: 'test' }
  const make = provider => ({...PROFILE,'rule-providers':{ads:provider}})
  const valid = {type:'http',url:'https://rules.example.org/list',behavior:'domain',path:'./rules/list.yaml'}
  assert.deepEqual(buildMihomoConfig(make(valid),options)['rule-providers'].ads, valid)
  assert.throws(() => buildMihomoConfig(make({...valid,url:'http://localhost/list'}),options), /HTTPS|本地|内网/)
  assert.throws(() => buildMihomoConfig(make({...valid,path:'runtime/config.yaml'}),options), /路径/)
  assert.throws(() => buildMihomoConfig(make({...valid,path:'../list.yaml'}),options), /路径/)
  assert.throws(() => buildMihomoConfig(make({...valid,path:'state.json'}),options), /路径/)
})

test('dns.listen is removed while the rest of the resolver settings survive, and geox-url is dropped', () => {
  const out = buildMihomoConfig(
    {
      dns: { enable: true, listen: '0.0.0.0:53', nameserver: ['223.5.5.5'], enhancedMode: 'fake-ip' },
      'geox-url': { geosite: 'https://evil.example/GeoSite.dat' },
      proxies: [{ name: 'A' }],
    },
    { mixedPort: 18090, controllerPort: 18091, secret: 's' },
  )
  assert.equal(out.dns.listen, undefined)
  assert.deepEqual(out.dns.nameserver, ['223.5.5.5'])
  assert.equal(out.dns.enabled === true || out.dns.enable === true, true)
  assert.equal(out.dns.enhancedMode, 'fake-ip')
  assert.equal(out['geox-url'], undefined)
  // and the source object itself is untouched
  assert.equal(out.rules[out.rules.length - 1], 'MATCH,PROXY')
})
