import test from 'node:test'
import assert from 'node:assert/strict'
import { analyzeProfile, decodeMaybeBase64, fetchSubscription } from '../lib/subscription.mjs'
import { publicAddress, parseEndpoint, approvedOrigins } from '../lib/targets.mjs'
import { boundedText, resolveAddress } from '../lib/download.mjs'
import { gzipSync } from 'node:zlib'

const YAML = `
proxies:
  - name: "HK 01"
    type: ss
    server: a.example
    port: 443
    cipher: aes-128-gcm
    password: x
proxy-groups:
  - name: PROXY
    type: select
    proxies: ["HK 01", DIRECT]
rules:
  - MATCH,PROXY
`

test('decodeMaybeBase64 decodes base64 and url-safe base64 of a Clash profile', () => {
  const b64 = Buffer.from(YAML, 'utf8').toString('base64')
  assert.equal(decodeMaybeBase64(b64), YAML)
  const urlSafe = b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  assert.equal(decodeMaybeBase64(urlSafe), YAML)
  assert.equal(decodeMaybeBase64(YAML), null)
  assert.equal(decodeMaybeBase64(''), null)
  assert.equal(decodeMaybeBase64('x'.repeat(80)), null)
})

test('analyzeProfile accepts a Clash profile and counts its parts', () => {
  const out = analyzeProfile(YAML)
  assert.equal(out.proxyCount, 1)
  assert.equal(out.groupCount, 1)
  assert.equal(out.providerCount, 0)
  assert.equal(out.data['proxy-groups'][0].name, 'PROXY')
})

test('analyzeProfile rejects HTML error/login pages', () => {
  assert.throws(() => analyzeProfile('<!doctype html><html><body>login</body></html>'), /HTML/)
  assert.throws(() => analyzeProfile('   <html></html>'), /HTML/)
})

test('analyzeProfile rejects empty, non-object and unrelated YAML', () => {
  assert.throws(() => analyzeProfile(''), /为空/)
  assert.throws(() => analyzeProfile('   \n  '), /为空/)
  assert.throws(() => analyzeProfile('- just\n- a list\n'), /YAML 对象/)
  assert.throws(() => analyzeProfile('foo: bar\n'), /proxies/)
  assert.throws(() => analyzeProfile('proxies: [unclosed'), /YAML 解析失败/)
})

test('analyzeProfile rejects a proxy entry without a name', () => {
  assert.throws(() => analyzeProfile('proxies:\n  - type: ss\n    server: a\n'), /缺少 name/)
})

test('analyzeProfile accepts proxy-providers only', () => {
  const out = analyzeProfile('proxy-providers:\n  sub:\n    type: http\n    url: https://example.com/sub.yaml\n')
  assert.equal(out.providerCount, 1)
  assert.equal(out.proxyCount, 0)
})

test('a subscription must be HTTPS on a public destination unless its exact origin is approved', () => {
  for (const ip of ['0.0.0.0', '127.0.0.1', '10.0.0.1', '169.254.1.2', '192.168.1.1', '::1', 'fe80::1', 'fc00::2', '::ffff:127.0.0.1']) {
    assert.equal(publicAddress(ip), false, ip)
  }
  assert.equal(publicAddress('1.1.1.1'), true)
  assert.equal(publicAddress('2606:4700:4700::1111'), true)
  assert.throws(() => parseEndpoint('http://example.org'), /HTTPS/)
  assert.throws(() => parseEndpoint('https://localhost/endpoint'), /本地|内网/)
  assert.throws(() => parseEndpoint('https://user:pass@example.org'), /凭据/)
  assert.equal(parseEndpoint('http://127.0.0.1:8123/path', ['http://127.0.0.1:8123']).port, '8123')
  assert.throws(() => parseEndpoint('http://127.0.0.1:8124/path', ['http://127.0.0.1:8123']))
})

test('subscription redirects recheck each origin, enforce limits and do not echo a token', async () => {
  const redirect = location => ({status: 302, headers: new Headers({ location })})
  const calls = []
  const fetchImpl = async (url, init) => {
    assert.equal(init.redirect, 'manual')
    calls.push(url.pathname)
    return calls.length === 1 ? redirect('/two') : redirect('http://localhost/private')
  }
  await assert.rejects(fetchSubscription('https://example.org/one', { fetchImpl }), /HTTPS|本地|内网/)
  assert.deepEqual(calls, ['/one', '/two'])
  await assert.rejects(fetchSubscription('https://example.org/start', { fetchImpl: async () => redirect('/again') }), /重定向/)
  await assert.rejects(fetchSubscription('https://example.org/start', { maxBytes: 20, fetchImpl: async () => new Response(YAML) }), /过大/)
  await assert.rejects(fetchSubscription('https://example.org/path?token=private', { fetchImpl: async url => { throw new Error(String(url)) } }), error => !error.message.includes('private'))
})

test('subscription parser caps input and expansion without disclosing YAML excerpts', () => {
  assert.throws(() => analyzeProfile('proxies: [private-data'), error => /YAML/.test(error.message) && !error.message.includes('private-data'))
  assert.throws(() => analyzeProfile('x'.repeat(8 * 1024 * 1024 + 1)), /过大/)
  assert.throws(() => analyzeProfile('proxies: &loop [*loop]'), /循环|结构|配置/)
  const withAlias = analyzeProfile('common: &common {type: socks5, port: 1080}\nproxies: [{<<: *common, name: A}]')
  assert.equal(withAlias.data.proxies[0].port, 1080)
})

test('approved origins are exact and ambiguous DNS responses cannot redirect a public download', async () => {
  const accepted = approvedOrigins(['http://localhost:7777/', 'https://files.example.org/path', 'not-a-url', 'http://localhost:7777'])
  assert.deepEqual(accepted, ['http://localhost:7777'])
  const policy = AbortSignal.timeout(1500)
  const addresses = async () => [{ address: '1.1.1.1', family: 4 }, { address: '::1', family: 6 }]
  await assert.rejects(resolveAddress('public.example.org', false, policy, addresses), /非公网/)
  assert.equal(await resolveAddress('approved.example.org', true, policy, addresses), '1.1.1.1')
  assert.equal(await resolveAddress('public.example.org', false, policy, async () => [{address:'1.1.1.1',family:4}]), '1.1.1.1')
})

test('limits apply to announced sizes, streaming bytes and decompressed subscription bodies', async () => {
  await assert.rejects(boundedText(new Response('ok', { headers: { 'content-length': '5000' } }), 4096), /过大/)
  const compressed = gzipSync(YAML)
  const zipped = () => new Response(compressed, { headers: { 'content-encoding': 'gzip' } })
  assert.equal(await boundedText(zipped(), 2048), YAML)
  const compressedLarge = () => new Response(gzipSync('a'.repeat(8192)), { headers: { 'content-encoding': 'gzip' } })
  await assert.rejects(fetchSubscription('https://public.example.org/sub', { maxBytes: 512, fetchImpl: compressedLarge }), /过大/)
  const result = await fetchSubscription('https://public.example.org/sub', {
    fetchImpl: async url => url.pathname === '/sub' ? new Response(null, {status: 302,headers: {location:'/valid'}}) : zipped(),
  })
  assert.equal(result, YAML)
})

test('fetchSubscription sends a Clash UA, follows the body and decodes base64', async () => {
  let seen = null
  const fetchImpl = async (url, init) => {
    seen = { url: String(url), init }
    return { ok: true, status: 200, text: async () => Buffer.from(YAML).toString('base64') }
  }
  const text = await fetchSubscription('https://sub.example/api/v1/client/subscribe?token=t', { fetchImpl })
  assert.match(seen.init.headers['user-agent'], /clash/i)
  assert.equal(text, YAML)
  assert.equal(analyzeProfile(text).proxyCount, 1)
})

test('fetchSubscription only accepts http(s) and reports HTTP errors', async () => {
  await assert.rejects(() => fetchSubscription('file:///etc/passwd', { fetchImpl: async () => ({}) }), /http\(s\)/)
  await assert.rejects(() => fetchSubscription('not a url', { fetchImpl: async () => ({}) }), /格式不正确/)
  await assert.rejects(
    () => fetchSubscription('https://sub.example/x', { fetchImpl: async () => ({ ok: false, status: 403 }) }),
    /HTTP 403/,
  )
  await assert.rejects(
    () => fetchSubscription('https://sub.example/x', { fetchImpl: async () => ({ ok: true, status: 200, text: async () => '  ' }) }),
    /空内容/,
  )
  await assert.rejects(
    () => fetchSubscription('https://sub.example/x', { fetchImpl: async () => { throw new Error('boom') } }),
    /订阅下载失败/,
  )
})
