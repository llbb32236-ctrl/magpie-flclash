import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { apiRequest, mihomoVersion, lastDelay, summarizeProxies } from '../lib/api.mjs'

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
