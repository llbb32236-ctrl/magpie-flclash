import test from 'node:test'
import assert from 'node:assert/strict'
import { analyzeProfile, decodeMaybeBase64, fetchSubscription } from '../lib/subscription.mjs'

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
