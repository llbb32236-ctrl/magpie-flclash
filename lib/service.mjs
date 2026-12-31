// The local HTTP service behind the page: serves the real UI (page/ui.html,
// app.js, style.css) and a small JSON API on 127.0.0.1 only.
//
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_PAGE_DIR = path.resolve(HERE, '..', 'page')
const DEFAULT_PORT = 3488
const MAX_BODY = 2 * 1024 * 1024
const SESSION_IDLE_MS = 60 * 60 * 1000
const MAX_SESSIONS = 128
const SERVICE_MARK = '/_magpie/service'
const LISTEN_RETRY_MS = 500
const LISTEN_RETRIES = 120

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
}

const STATIC_FILES = {
  '/app.js': 'app.js',
  '/group-editor.js': 'group-editor.js',
  '/style.css': 'style.css',
  '/ui.html': 'ui.html',
  '/icon.svg': 'icon.svg',
}

export function normalizePort(value, fallback = DEFAULT_PORT) {
  const port = Number(value)
  return Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : fallback
}

export function tokenOk(expected, got) {
  if (typeof got !== 'string' || typeof expected !== 'string') return false
  const a = Buffer.from(got)
  const b = Buffer.from(expected)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

/** Host header must name loopback (blocks DNS-rebinding pages). */
export function hostAllowed(hostHeader, port) {
  const raw = String(hostHeader || '').toLowerCase()
  if (!raw) return false
  return raw === `127.0.0.1:${port}` || raw === `localhost:${port}` || raw === `[::1]:${port}`
}

/** Strip a reverse proxy's `/_magpie/service` prefix if one kept it in the path. */
export function servicePath(pathname) {
  const raw = String(pathname || '/')
  const mark = raw.lastIndexOf(SERVICE_MARK)
  const rest = mark >= 0 ? (raw.slice(mark + SERVICE_MARK.length) || '/') : raw
  return rest.startsWith('/') ? rest : '/' + rest
}

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        const error = new Error('请求体过大')
        error.status = 413
        reject(error)
        req.resume()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function sendJson(res, status, value, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  })
  res.end(JSON.stringify(value))
}

function sendText(res, status, text, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  })
  res.end(text)
}

/**
 * Start the service. Returns a handle: { port, server, listening, close }.
 * `getHost()` returns the ProxyCenterHost (or anything with snapshot() and
 * handleRpc(payload)). `listening` resolves once the port is bound; while a
 * retiring host still holds it, binding is retried every 500 ms for a minute.
 */
export function createService({ port: portValue, accessKey = '', getHost, log = () => {}, pageDir = DEFAULT_PAGE_DIR, now = Date.now } = {}) {
  const port = normalizePort(portValue)
  const sessions = new Map()
  const localSources = 'http://127.0.0.1:' + port + ' http://localhost:' + port
  const policy = [
    "default-src 'none'", "base-uri 'none'", "form-action 'none'", "object-src 'none'",
    "frame-ancestors 'self' http://127.0.0.1:* http://localhost:* http://wails.localhost https://wails.localhost wails://localhost",
    ...['script-src', 'style-src', 'connect-src', 'img-src'].map(directive => directive + " 'self' " + localSources),
  ].join('; ')
  let failures = 0
  let retryAt = 0
  const state = { port, server: null, closed: false, attempts: 0 }

  function newSession() {
    const timestamp = now()
    for (const [token, session] of sessions) {
      if (session.expires <= timestamp) sessions.delete(token)
    }
    if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value)
    const token = crypto.randomBytes(24).toString('hex')
    sessions.set(token, { unlocked: !accessKey, expires: timestamp + SESSION_IDLE_MS })
    return token
  }

  const servePageFile = (req, res, name) => {
    try {
      const document = name === 'ui.html'
      if (document) {
        const { origin, 'sec-fetch-dest': destination, 'sec-fetch-mode': mode } = req.headers
        if ((destination && !['document', 'iframe', 'frame'].includes(destination))
          || (mode && mode !== 'navigate')
          || (origin && origin !== 'null' && origin !== 'http://' + req.headers.host)) {
          sendText(res, 403, 'navigation required')
          return
        }
      }
      let data = fs.readFileSync(path.join(pageDir, name))
      if (document && req.method === 'GET') data = data.toString('utf8').replace('%%PC_SESSION%%', newSession())
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(name)] || 'application/octet-stream',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        ...(document ? { 'Content-Security-Policy': policy, 'Cross-Origin-Resource-Policy': 'same-origin' } : {}),
      })
      res.end(data)
    } catch {
      sendText(res, 404, 'not found')
    }
  }

  async function handleApi(req, res, pathname) {
    const isState = pathname === '/api/state'
    const isCmd = pathname === '/api/cmd'
    if (!isState && !isCmd) { sendText(res, 404, 'not found'); return }

    // Sandboxed plugin pages have an opaque origin and send `Origin: null`.
    // A page opened straight from this service in a normal browser tab sends
    // our own loopback origin; it is same-origin, so it needs no CORS grant.
    // Anything else (another website) is refused.
    const origin = req.headers.origin
    const nullOrigin = origin === 'null'
    const ownOrigin = origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`
    if (origin !== undefined && !nullOrigin && !ownOrigin) { sendText(res, 403, 'forbidden origin'); return }
    const cors = nullOrigin ? { 'Access-Control-Allow-Origin': 'null', Vary: 'Origin' } : {}

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        ...cors,
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-PC-Token, X-PC-Key',
        'Access-Control-Max-Age': '600',
        'Cache-Control': 'no-store',
      })
      res.end()
      return
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'magpie-proxy-center/error', message: 'method not allowed' } }, cors)
      return
    }
    const token = req.headers['x-pc-token']
    const session = sessions.get(token)
    const timestamp = now()
    if (!session || session.expires <= timestamp) {
      sessions.delete(token)
      sendJson(res, 403, {
        ok: false,
        error: { code: 'magpie-proxy-center/token', message: '页面令牌已失效，正在重新加载…' },
      }, cors)
      return
    }

    if (!session.unlocked) {
      const given = req.headers['x-pc-key']
      if (!given || timestamp < retryAt || !tokenOk(encodeURIComponent(accessKey), given)) {
        if (given && timestamp >= retryAt) {
          failures++
          if (failures >= 5) retryAt = timestamp + 10000
        }
        sendJson(res, 401, { ok: false, error: { message: timestamp < retryAt ? '请在 10 秒后重试' : '需要管理密钥' } }, cors)
        return
      }
      failures = 0
      session.unlocked = true
    }
    session.expires = timestamp + SESSION_IDLE_MS
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
      sendJson(res, 415, { ok: false, error: { message: '仅接受 JSON 请求' } }, cors)
      return
    }

    let payload
    try {
      payload = JSON.parse((await readBody(req, isState ? 4096 : MAX_BODY)) || '{}')
    } catch (error) {
      const status = error?.status === 413 ? 413 : 400
      sendJson(res, status, {
        ok: false,
        error: { code: 'magpie-proxy-center/error', message: status === 413 ? '请求体过大' : '请求不是有效的 JSON' },
      }, cors)
      return
    }
    let app
    try { app = await getHost() } catch {
      sendJson(res, 503, { ok: false, error: { message: '代理中心初始化失败，请核对 state.json 和目录权限' } }, cors)
      return
    }
    if (isState) {
      sendJson(res, 200, { ok: true, value: await app.snapshot() }, cors)
      return
    }
    const action = typeof payload?.action === 'string' ? payload.action : ''
    if (!action) {
      sendJson(res, 400, { ok: false, error: { code: 'magpie-proxy-center/error', message: '缺少 action' } }, cors)
      return
    }
    const args = payload.args && typeof payload.args === 'object' && !Array.isArray(payload.args) ? payload.args : {}
    const result = await app.handleRpc({ action, args })
    sendJson(res, 200, result, cors)
  }

  async function handleRequest(req, res) {
    try {
      if (!hostAllowed(req.headers.host, port)) { sendText(res, 403, 'forbidden host'); return }
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      const pathname = servicePath(url.pathname)

      if (pathname.startsWith('/api/')) { await handleApi(req, res, pathname); return }

      if (req.method !== 'GET' && req.method !== 'HEAD') { sendText(res, 405, 'method not allowed'); return }

      if (pathname === '/ping.js') {
        res.writeHead(200, {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        })
        res.end('window.__PC_UP = 1;\n')
        return
      }
      if (STATIC_FILES[pathname]) { servePageFile(req, res, STATIC_FILES[pathname]); return }
      if (pathname === '/' || pathname === '/index.html') {
        servePageFile(req, res, 'ui.html')
        return
      }
      sendText(res, 404, 'not found')
    } catch (error) {
      try {
        sendJson(res, 500, {
          ok: false,
          error: { code: 'magpie-proxy-center/error', message: '插件服务暂时不可用' },
        })
      } catch {}
    }
  }

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((error) => {
      log(`request failed: ${error?.message || error}`)
      try { res.destroy() } catch {}
    })
  })
  state.server = server

  let resolveListening
  const listening = new Promise((resolve) => { resolveListening = resolve })
  let resolved = false
  server.on('listening', () => {
    state.attempts = 0
    log(`service listening on http://127.0.0.1:${port}`)
    if (!resolved) { resolved = true; resolveListening() }
  })
  server.on('error', (error) => {
    if (error?.code === 'EADDRINUSE' && !state.closed && state.attempts < LISTEN_RETRIES) {
      // A retiring host may still hold the port for a moment; keep trying.
      state.attempts += 1
      const timer = setTimeout(() => {
        if (state.closed) return
        try { server.listen(port, '127.0.0.1') } catch {}
      }, LISTEN_RETRY_MS)
      if (typeof timer.unref === 'function') timer.unref()
      return
    }
    log(`service error: ${error?.message || error}`)
  })
  try { server.listen(port, '127.0.0.1') } catch (error) { log(`listen failed: ${error?.message || error}`) }

  return {
    port,
    server,
    listening,
    close() {
      state.closed = true
      sessions.clear()
      try { server.close() } catch {}
      try { server.closeAllConnections?.() } catch {}
    },
  }
}
