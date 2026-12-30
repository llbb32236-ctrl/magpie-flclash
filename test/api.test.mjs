import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { apiRequest, mihomoVersion, lastDelay, summarizeProxies, summarizeConnections, defaultPolicy, testableNodes } from '../lib/api.mjs'

test('lastDelay reads the most recent delay from history', () => {
  assert.equal(lastDelay({ history: [{ delay: 50 }, { delay: 120 }] }), 120)
  assert.equal(lastDelay({ history: [{ delay: 50 }, { delay: 0 }] }), 0)
  assert.equal(lastDelay({ history: [] }), null)
  assert.equal(lastDelay({}), null)
  assert.equal(lastDelay(null), null)
  assert.equal(lastDelay({ history: [{ delay: 'x' }] }), null)
})

test('summarizeProxies keeps groups, skips GLOBAL and plain nodes, and carries node delays', () => {
  const payload = {
    proxies: {
      GLOBAL: { type: 'Selector', now: 'PROXY', all: ['PROXY', 'DIRECT'] },
      PROXY: { type: 'Selector', now: 'HK 01', all: ['HK 01', 'JP 02', 'DIRECT'] },
      Auto: { type: 'URLTest', now: 'JP 02', all: ['HK 01', 'JP 02'] },
      'HK 01': { type: 'Shadowsocks', history: [{ delay: 88 }, { delay: 64 }] },
      'JP 02': { type: 'Vmess', history: [] },
      DIRECT: { type: 'Direct', history: [] },
      Empty: { type: 'Selector', all: [] },
      Weird: { type: 'Unknown', all: ['HK 01'] },
    },
  }
  const out = summarizeProxies(payload)
  assert.equal(out.groups.length, 2)
  assert.deepEqual(out.groups[0], {
    name: 'PROXY', type: 'Selector', now: 'HK 01',
    nodes: [
      { name: 'HK 01', type: 'Shadowsocks', delay: 64 },
      { name: 'JP 02', type: 'Vmess', delay: null },
      { name: 'DIRECT', type: 'Direct', delay: null },
    ],
  })
  assert.deepEqual(out.groups[1], {
    name: 'Auto', type: 'URLTest', now: 'JP 02',
    nodes: [
      { name: 'HK 01', type: 'Shadowsocks', delay: 64 },
      { name: 'JP 02', type: 'Vmess', delay: null },
    ],
  })
  assert.deepEqual(summarizeProxies(null), { groups: [] })
  assert.deepEqual(summarizeProxies({}), { groups: [] })
})

test('apiRequest sends the bearer secret and parses JSON', async (t) => {
  let seen = null
  const server = http.createServer((req, res) => {
    seen = { url: req.url, method: req.method, auth: req.headers.authorization, body: '' }
    req.on('data', (c) => { seen.body += c })
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ version: 'v1.19.33', echo: seen.body }))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const port = server.address().port

  const out = await apiRequest(port, 'topsecret', 'PUT', '/proxies/PROXY', { name: 'HK 01' })
  assert.equal(out.version, 'v1.19.33')
  assert.equal(seen.auth, 'Bearer topsecret')
  assert.equal(seen.method, 'PUT')
  assert.equal(seen.url, '/proxies/PROXY')
  assert.deepEqual(JSON.parse(seen.body), { name: 'HK 01' })
  assert.equal(await mihomoVersion(port, 'topsecret'), 'v1.19.33')
})

test('apiRequest surfaces the controller error message and status', async (t) => {
  const server = http.createServer((req, res) => {
    res.writeHead(400, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ message: 'selector is not a Selector' }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const port = server.address().port
  await assert.rejects(() => apiRequest(port, 's', 'PUT', '/proxies/X', { name: 'Y' }), (error) => {
    assert.equal(error.message, 'selector is not a Selector')
    assert.equal(error.status, 400)
    return true
  })
  assert.equal(await mihomoVersion(port, 's'), null)
})

test('mihomoVersion returns null when nothing is listening', async () => {
  assert.equal(await mihomoVersion(1, 's', 300), null)
})

function subscription() {
  const members = ['剩余流量：172.62 GB', '距离下次重置剩余：11 天', '套餐到期：2027-12-10', '东京', '西雅图', '东京']
  return {
    proxies: {
      GLOBAL: { type: 'Selector', now: '西雅图', all: ['DIRECT', '主线路', '西雅图'] },
      故障转移: { type: 'Fallback', all: members, now: members[0] },
      自动选择: { type: 'URLTest', all: members, now: '东京' },
      备用: { type: 'Selector', all: ['西雅图'], now: '西雅图' },
      主线路: { type: 'Selector', all: ['自动选择', '故障转移', ...members, 'DIRECT'], now: '自动选择' },
      东京: { type: 'Trojan', history: [{ delay: 71 }] },
      西雅图: { type: 'Shadowsocks', history: [{ delay: 165 }] },
      DIRECT: { type: 'Direct' },
    },
  }
}

test('the overview resolves the default policy through nested groups and uses live latency', () => {
  const ruleTarget = defaultPolicy({ rules: ['DOMAIN,example.org,备用', 'MATCH, 主线路'] })
  const result = summarizeProxies(subscription(), { ruleTarget })
  assert.equal(ruleTarget, '主线路')
  assert.equal(result.primaryGroup, '主线路')
  assert.deepEqual(result.current, { name: '东京', type: 'Trojan', delay: 71, path: ['主线路', '自动选择'] })
  assert.equal(defaultPolicy({ rules: ['FINAL,西雅图'] }), '西雅图')
  assert.equal(defaultPolicy({ rules: ['DOMAIN,example.org,备用'] }), null)
  assert.equal(summarizeProxies(subscription(), { ruleTarget: '西雅图' }).current.name, '西雅图')
})

test('a group retains its choices once and quota labels move to subscription details', () => {
  const original = subscription()
  const result = summarizeProxies(original)
  assert.equal(result.notices.length, 3)
  assert.equal(result.nodeCount, 2)
  assert.equal(result.groups.find(group => group.name === '故障转移').now, null)
  assert.deepEqual(result.groups.find(group => group.name === '自动选择').nodes.map(node => node.name), ['东京', '西雅图'])
  assert.deepEqual(testableNodes(result.groups).sort(), ['东京', '西雅图'].sort())
  assert.equal(original.proxies.自动选择.all.length, 6)
  assert.ok(result.groups.some(group => group.nodes.some(node => node.name === '自动选择')))
  assert.equal(summarizeProxies(original, { ruleTarget: '故障转移' }).current.name, null)
})

test('global follows GLOBAL, direct ignores picks, and a loop never invents a node', () => {
  const data = subscription()
  const global = summarizeProxies(data, { mode: 'global' })
  assert.equal(global.groups[0].name, 'GLOBAL')
  assert.equal(global.primaryGroup, 'GLOBAL')
  assert.equal(global.current.name, '西雅图')
  assert.equal(summarizeProxies(data, { mode: 'direct' }).current.name, 'DIRECT')
  assert.equal(summarizeProxies(data, { ruleTarget: 'DIRECT' }).current.name, 'DIRECT')
  data.proxies.自动选择.now = '主线路'
  data.proxies.自动选择.all.push('主线路')
  assert.equal(summarizeProxies(data, { ruleTarget: '主线路' }).current.name, null)
  data.proxies.自动选择.type = 'LoadBalance'
  assert.equal(summarizeProxies(data, { ruleTarget: '主线路' }).current.type, 'LoadBalance')
})

test('a selected provider member can be reported before its detail record is available', () => {
  const data = { proxies: { PROXY: { type: 'Selector', now: '订阅 A', all: ['订阅 A'] } } }
  assert.deepEqual(summarizeProxies(data).current, { name: '订阅 A', type: '', delay: null, path: ['PROXY'] })
  data.proxies.PROXY.now = '不存在的条目'
  assert.equal(summarizeProxies(data).current.name, null)
  data.proxies.PROXY.now = '订阅 A'
  assert.equal(summarizeProxies(data, { mode: 'global' }).current.name, null)
})

test('connection summaries aggregate by egress without sending destinations or process names', () => {
  const metadata = { network: 'tcp', host: 'private.example', process: 'private-process', sourceIP: '10.1.2.3' }
  const payload = {
    uploadTotal: 200, downloadTotal: 1000,
    connections: [
      { metadata, chains: ['东京', '自动选择', '主线路'], upload: 10, download: 120 },
      { metadata, chains: ['东京', '自动选择', '主线路'], upload: 12, download: 130 },
      { metadata: { network: 'udp' }, chains: ['DIRECT'], upload: 2, download: 10 },
    ],
  }
  const summary = summarizeConnections(payload)
  assert.equal(summary.uploadTotal, 200)
  assert.equal(summary.downloadTotal, 1000)
  assert.equal(summary.total, 3)
  assert.equal(summary.tcp, 2)
  assert.equal(summary.udp, 1)
  assert.deepEqual(summary.rows[0], { node: '东京', group: '主线路', count: 2, upload: 22, download: 250 })
  assert.doesNotMatch(JSON.stringify(summary), /private|10\.1\.2\.3/)
  assert.equal(summarizeConnections({ uploadTotal: 0, downloadTotal: 0, connections: null }).total, 0)
  assert.equal(summarizeConnections({}), null)
})
