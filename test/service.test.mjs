import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import http from 'node:http'
import { Script } from 'node:vm'
import {
  createService, normalizePort, tokenOk, hostAllowed, servicePath,
} from '../lib/service.mjs'
import { ProxyCenterHost } from '../lib/app.mjs'

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-service-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

function request(port, { method = 'GET', path: urlPath = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : (typeof body === 'string' ? body : JSON.stringify(body))
    const req = http.request({
      host: '127.0.0.1', port, method, path: urlPath,
      headers: {
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...headers,
      },
    }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json = null
        try { json = JSON.parse(text) } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json })
      })
    })
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

function withTimeout(promise, ms = 8000) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms)),
  ])
}

test('normalizePort accepts only unprivileged ports and falls back otherwise', () => {
  assert.equal(normalizePort(3488), 3488)
  assert.equal(normalizePort('4000'), 4000)
  assert.equal(normalizePort(80), 3488)
  assert.equal(normalizePort(70000), 3488)
  assert.equal(normalizePort('abc'), 3488)
  assert.equal(normalizePort(undefined, 5000), 5000)
  assert.equal(normalizePort(0, 5000), 5000)
})

test('tokenOk compares in constant length-safe fashion', () => {
  assert.equal(tokenOk('abc123', 'abc123'), true)
  assert.equal(tokenOk('abc123', 'abc124'), false)
  assert.equal(tokenOk('abc123', 'abc'), false)
  assert.equal(tokenOk('abc123', undefined), false)
  assert.equal(tokenOk(undefined, 'abc'), false)
})

test('hostAllowed accepts loopback Host headers only', () => {
  assert.equal(hostAllowed('127.0.0.1:3488', 3488), true)
  assert.equal(hostAllowed('localhost:3488', 3488), true)
  assert.equal(hostAllowed('[::1]:3488', 3488), true)
  assert.equal(hostAllowed('', 3488), false)
  assert.equal(hostAllowed('evil.example:3488', 3488), false)
  assert.equal(hostAllowed('127.0.0.1:9999', 3488), false)
  assert.equal(hostAllowed('127.0.0.1.evil.example:3488', 3488), false)
})

test('servicePath strips a kept /_magpie/service prefix', () => {
  assert.equal(servicePath('/api/state'), '/api/state')
  assert.equal(servicePath('/_magpie/service'), '/')
  assert.equal(servicePath('/_magpie/service/'), '/')
  assert.equal(servicePath('/_magpie/service/api/cmd'), '/api/cmd')
  assert.equal(servicePath('/_magpie/plugin/tok/_magpie/service/api/state'), '/api/state')
  assert.equal(servicePath('/_magpie/plugin/tok/_magpie/service/app.js'), '/app.js')
  assert.equal(servicePath(''), '/')
})

test('HTTP service: serves UI + token-gated API on loopback only', async (t) => {
  const configDir = tempDir(t)
  fs.writeFileSync(path.join(configDir, 'settings.json'), JSON.stringify({ proxy: 'http://127.0.0.1:7890' }))
  fs.writeFileSync(path.join(configDir, 'providers.json'), JSON.stringify({
    providers: [{ id: 'p1', name: 'Provider One' }],
  }))

  const host = new ProxyCenterHost({ configDir })
  await host.init({ autoStart: false, takeOverMagpie: false })
  const port = await freePort()
  const svc = createService({ port, getHost: () => host })
  t.after(() => svc.close())
  await withTimeout(svc.listening)
  const home = await request(port, { path: '/' })
  const token = documentToken(home)
  assert.equal(home.status, 200)
  assert.match(home.text, /id="btn-test-group"[^>]*>.*本组测速/)
  assert.match(home.text, /<progress id="test-meter"/)
  assert.doesNotMatch(home.text, /全部测速|btn-test-all/)
  assert.match(home.headers['content-type'], /text\/html/)
  assert.match(home.text, /<script src="group-editor\.js"><\/script>\s*<script src="app\.js"><\/script>/,
    'Magpie opaque frames need classic scripts in dependency order')
  for (const label of ['下载并添加', '保存为本地配置']) {
    assert.match(home.text, new RegExp(`<button\\b[^>]*type="button"[^>]*>${label}</button>`),
      `${label} must work without form submission in Magpie's allow-scripts sandbox`)
  }
  assert.match(home.headers['content-security-policy'], /frame-ancestors 'self'/)
  assert.match(home.headers['content-security-policy'], /wails:/)
  assert.equal(home.headers['cache-control'], 'no-store')
  assert.equal(home.headers['x-content-type-options'], 'nosniff')
  assert.equal(home.headers['access-control-allow-origin'], undefined)

  const boot = await request(port, { path: '/boot.js' })
  assert.equal(boot.status, 404)
  assert.ok(!boot.text.includes(token))
  assert.equal(boot.headers['access-control-allow-origin'], undefined)

  const editor = await request(port, { path: '/group-editor.js' })
  assert.equal(editor.status, 200)
  const sandbox = {}
  new Script(editor.text).runInNewContext(sandbox)
  assert.equal(typeof sandbox.createGroupEditor, 'function')
  const appJs = await request(port, { path: '/app.js' })
  assert.equal(appJs.status, 200)
  assert.doesNotThrow(() => new Script(appJs.text))
  assert.match(appJs.text, /X-PC-Token/)
  assert.equal((await request(port, { path: '/style.css' })).status, 200)
  assert.equal((await request(port, { path: '/icon.svg' })).status, 200)
  assert.equal((await request(port, { path: '/ping.js' })).status, 200)
  assert.equal((await request(port, { path: '/nope.txt' })).status, 404)
  assert.equal((await request(port, { method: 'POST', path: '/' })).status, 405)

  // ── API: GET refused, token required, CORS only for Origin: null ──
  assert.equal((await request(port, { path: '/api/state' })).status, 405)
  assert.equal((await request(port, { method: 'POST', path: '/api/state', body: {} })).status, 403)
  assert.equal((await request(port, { method: 'POST', path: '/api/state', headers: { 'X-PC-Token': 'wrong' }, body: {} })).status, 403)
  assert.equal((await request(port, { method: 'POST', path: '/api/unknown', body: {} })).status, 404)

  const preflight = await request(port, { method: 'OPTIONS', path: '/api/cmd', headers: { Origin: 'null' } })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers['access-control-allow-origin'], 'null')
  assert.match(preflight.headers['access-control-allow-headers'], /X-PC-Token/)
  assert.match(preflight.headers['access-control-allow-methods'], /POST/)

  const evilPreflight = await request(port, { method: 'OPTIONS', path: '/api/cmd', headers: { Origin: 'https://evil.example' } })
  assert.equal(evilPreflight.status, 403)
  assert.equal(evilPreflight.headers['access-control-allow-origin'], undefined)

  const evilPost = await request(port, {
    method: 'POST', path: '/api/cmd', headers: { Origin: 'https://evil.example', 'X-PC-Token': token },
    body: { action: 'status' },
  })
  assert.equal(evilPost.status, 403)
  assert.equal(evilPost.headers['access-control-allow-origin'], undefined)

  // the UI opened straight from this service in a browser tab (same origin)
  const ownOrigin = await request(port, {
    method: 'POST', path: '/api/state', headers: { Origin: `http://127.0.0.1:${port}`, 'X-PC-Token': token }, body: {},
  })
  assert.equal(ownOrigin.status, 200)
  assert.equal(ownOrigin.json.ok, true)
  assert.equal(ownOrigin.headers['access-control-allow-origin'], undefined)
  // but a look-alike origin on another port is not ours
  const otherPort = await request(port, {
    method: 'POST', path: '/api/state', headers: { Origin: 'http://127.0.0.1:1', 'X-PC-Token': token }, body: {},
  })
  assert.equal(otherPort.status, 403)

  const state = await request(port, { method: 'POST', path: '/api/state', headers: { Origin: 'null', 'X-PC-Token': token }, body: {} })
  assert.equal(state.status, 200)
  assert.equal(state.headers['access-control-allow-origin'], 'null')
  assert.match(state.headers.vary, /Origin/)
  assert.equal(state.json.ok, true)
  assert.equal(state.json.value.status.running, false)
  assert.equal(state.json.value.status.magpieProxy, 'http://127.0.0.1:7890')
  assert.equal(state.json.value.providerRoutes.providers[0].id, 'p1')
  assert.equal(state.json.value.providerRoutes.providers[0].route, null)
  assert.equal(state.json.value.providers, undefined) // profile YAML is never in the state payload

  // proxied path (prefix kept) works the same
  const proxied = await request(port, {
    method: 'POST', path: '/_magpie/plugin/abc/_magpie/service/api/state',
    headers: { Origin: 'null', 'X-PC-Token': token }, body: {},
  })
  assert.equal(proxied.status, 200)
  assert.equal(proxied.json.ok, true)

  // Host header check blocks DNS rebinding
  const badHost = await request(port, {
    method: 'POST', path: '/api/state', headers: { Host: 'evil.example', Origin: 'null', 'X-PC-Token': token }, body: {},
  })
  assert.equal(badHost.status, 403)

  // ── commands over HTTP ──
  const cmd = (action, args, extraHeaders = {}) => request(port, {
    method: 'POST', path: '/api/cmd',
    headers: { Origin: 'null', 'X-PC-Token': token, ...extraHeaders },
    body: { action, args },
  })

  const mode = await cmd('settings.update', { mode: 'global' })
  assert.equal(mode.status, 200)
  assert.equal(mode.json.ok, true)
  assert.equal(mode.json.value.mode, 'global')
  const afterMode = await request(port, { method: 'POST', path: '/api/state', headers: { Origin: 'null', 'X-PC-Token': token }, body: {} })
  assert.equal(afterMode.json.value.status.mode, 'global')

  const yaml = [
    'proxies:',
    '  - {name: "HK 01", type: ss, server: a.example, port: 443, cipher: aes-128-gcm, password: x}',
    '  - {name: "JP 02", type: ss, server: b.example, port: 443, cipher: aes-128-gcm, password: x}',
    'proxy-groups:',
    '  - {name: PROXY, type: select, proxies: ["HK 01", "JP 02", DIRECT]}',
    'rules:',
    '  - MATCH,PROXY',
  ].join('\n')
  const added = await cmd('profiles.add', { name: 'My Sub', content: yaml })
  assert.equal(added.status, 200)
  assert.equal(added.json.ok, true, JSON.stringify(added.json))
  assert.equal(added.json.value.profile.name, 'My Sub')
  assert.equal(added.json.value.profile.proxyCount, 2)
  assert.equal(added.json.value.profile.active, true)

  const listed = await cmd('profiles.list')
  assert.equal(listed.json.value.profiles.length, 1)
  const id = listed.json.value.profiles[0].id

  const read = await cmd('profiles.read', { id })
  assert.equal(read.json.ok, true)
  assert.ok(read.json.value.content.includes('HK 01'))

  const updated = await cmd('profiles.update', { id, content: yaml + '\n# edited\n' })
  assert.equal(updated.json.ok, true)

  // a provider route cannot be applied while the core is not ready
  const route = await cmd('providerRoutes.set', { provider: 'p1', node: 'HK 01' })
  assert.equal(route.status, 200)
  assert.equal(route.json.ok, false)
  assert.match(route.json.error.message, /核心/)

  // unknown action and malformed bodies come back as structured errors
  const unknown = await cmd('does.not.exist')
  assert.equal(unknown.status, 200)
  assert.equal(unknown.json.ok, false)
  assert.match(unknown.json.error.message, /未知操作/)
  assert.equal((await request(port, { method: 'POST', path: '/api/cmd', headers: { 'X-PC-Token': token }, body: '{oops' })).status, 400)
  assert.equal((await request(port, { method: 'POST', path: '/api/cmd', headers: { 'X-PC-Token': token }, body: { args: {} } })).status, 400)

  const deleted = await cmd('profiles.delete', { id })
  assert.equal(deleted.json.ok, true)
  assert.equal(deleted.json.value.activeId, null)
  assert.equal(fs.existsSync(path.join(configDir, 'proxy-center', 'profiles', `${id}.yaml`)), false)
})

test('createService retries while the port is still held by a retiring host', async (t) => {
  const port = await freePort()
  const blocker = net.createServer()
  await new Promise((resolve) => blocker.listen(port, '127.0.0.1', resolve))

  let snapshotCalls = 0
  const fakeHost = { snapshot: async () => ({ n: ++snapshotCalls }), handleRpc: async () => ({ ok: true, value: {} }) }
  const svc = createService({ port, getHost: () => fakeHost })
  t.after(() => svc.close())
  let listened = false
  svc.listening.then(() => { listened = true })
  await new Promise((resolve) => setTimeout(resolve, 700))
  assert.equal(listened, false)

  await new Promise((resolve) => blocker.close(resolve))
  await withTimeout(svc.listening, 4000)
  const token = documentToken(await request(port, { path: '/' }))
  const state = await request(port, { method: 'POST', path: '/api/state', headers: { 'X-PC-Token': token }, body: {} })
  assert.equal(state.status, 200)
  assert.equal(state.json.value.n, 1)
})

function documentToken(response) {
  const match = /<meta name="pc-session" content="([a-f0-9]{48})">/.exec(response.text)
  assert.ok(match, 'missing page session')
  return match[1]
}

test('navigation issues independent, expiring sessions without a script or cross-origin bootstrap', async context => {
  let now = Date.now()
  const port = await freePort()
  const service = createService({ port, now: () => now, getHost: () => ({ snapshot: async () => ({ ready: true }) }) })
  context.after(() => service.close())
  await service.listening
  const first = documentToken(await request(port))
  const next = documentToken(await request(port, { path: '/_magpie/plugin/entry/_magpie/service/', headers: { 'Sec-Fetch-Dest': 'iframe', 'Sec-Fetch-Mode': 'navigate' } }))
  assert.notEqual(first, next)
  for (const headers of [{ 'Sec-Fetch-Dest': 'script' }, { Origin: 'https://example.org' }, { 'Sec-Fetch-Mode': 'cors' }]) {
    assert.equal((await request(port, { headers })).status, 403)
  }
  const read = token => request(port, { method: 'POST', path: '/api/state', headers: { Origin: 'null', 'X-PC-Token': token }, body: {} })
  assert.equal((await read(first)).status, 200)
  now += 24 * 3600 * 1000
  assert.equal((await read(first)).status, 403)
  assert.equal((await read(next)).status, 403)
})

test('optional management credentials grant access to a single document only', async context => {
  const port = await freePort()
  const accessKey = 'test-only-admin-key'
  const service = createService({ port, accessKey, getHost: () => ({ snapshot: async () => ({ ready: true }) }) })
  context.after(() => service.close())
  await service.listening
  const page = await request(port)
  assert.equal(page.text.includes(accessKey), false)
  const first = documentToken(page)
  const other = documentToken(await request(port))
  const read = (token, key) => request(port, { method: 'POST', path: '/api/state', headers: {
    'X-PC-Token': token, Origin: 'null', ...(key ? { 'X-PC-Key': key } : {}),
  }, body: {} })
  assert.equal((await read(first)).status, 401)
  assert.equal((await read(first, 'incorrect')).status, 401)
  assert.equal((await read(first, accessKey)).status, 200)
  assert.equal((await read(first)).status, 200)
  assert.equal((await read(other)).status, 401)
})

test('malformed or oversized API requests never reach the host', async context => {
  const port = await freePort()
  let calls = 0
  const service = createService({port, getHost: () => ({ handleRpc: () => { calls++; return {ok:true} } })})
  context.after(() => service.close())
  await service.listening
  const token = documentToken(await request(port))
  const options = {method:'POST',path:'/api/cmd',headers:{'X-PC-Token':token}}
  assert.equal((await request(port,{...options,headers:{...options.headers,'Content-Type':'text/plain'},body:'{}'})).status, 415)
  assert.equal((await request(port,{...options,body:'x'.repeat(2 * 1024 * 1024 + 1)})).status, 413)
  assert.equal((await request(port,{...options,body:'{broken'})).status, 400)
  assert.equal(calls,0)
})
