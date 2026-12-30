// The local HTTP service behind the page: serves the real UI (page/ui.html,
// app.js, style.css) and a small JSON API on 127.0.0.1 only.
//
// Threat model: Magpie shows plugin pages in a sandboxed frame (opaque origin,
// connect-src 'none'). After the frame navigates to this service it can fetch
// same-origin paths, but those requests carry `Origin: null`, and so could a
// sandboxed frame on any website. Therefore:
//   * /api/* requires the per-host random token (X-PC-Token), never a cookie;
//   * CORS headers are only ever sent for `Origin: null` and only on /api/*;
//   * a non-null Origin on /api/* is refused outright;
//   * the Host header must be loopback (DNS-rebinding check);
//   * GET /api/* is refused, so state/logs never appear in a cacheable or
//     history-visible URL;
//   * the UI itself is served without the token in the HTML — boot.js (no-store)
//     carries it, so the API token does not sit in a page URL or a static file.
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_PAGE_DIR = path.resolve(HERE, '..', 'page')
const DEFAULT_PORT = 3488
const MAX_BODY = 2 * 1024 * 1024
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
  if (!raw) return true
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
        try { req.destroy() } catch {}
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
 * Start the service. Returns a handle: { port, token, server, listening, close }.
 * `getHost()` returns the ProxyCenterHost (or anything with snapshot() and
 * handleRpc(payload)). `listening` resolves once the port is bound; while a
 * retiring host still holds it, binding is retried every 500 ms for a minute.
 */
export function createService({ port: portValue, token, getHost, log = () => {}, pageDir = DEFAULT_PAGE_DIR } = {}) {
  const port = normalizePort(portValue)
  const secret = typeof token === 'string' && token ? token : crypto.randomBytes(24).toString('hex')
  const state = { port, server: null, closed: false, attempts: 0 }

  const servePageFile = (res, name) => {
    try {
      const data = fs.readFileSync(path.join(pageDir, name))
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(name)] || 'application/octet-stream',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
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
        'Access-Control-Allow-Headers': 'Content-Type, X-PC-Token',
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
    if (!tokenOk(secret, req.headers['x-pc-token'])) {
      sendJson(res, 403, {
        ok: false,
        error: { code: 'magpie-proxy-center/token', message: '页面令牌已失效，正在重新加载…' },
      }, cors)
      return
    }

    const app = getHost()
    if (isState) {
      sendJson(res, 200, { ok: true, value: await app.snapshot() }, cors)
      return
    }

    let payload
    try {
      payload = JSON.parse((await readBody(req)) || '{}')
    } catch (error) {
      const status = error?.status === 413 ? 413 : 400
      sendJson(res, status, {
        ok: false,
        error: { code: 'magpie-proxy-center/error', message: status === 413 ? '请求体过大' : '请求不是有效的 JSON' },
      }, cors)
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

      if (pathname === '/boot.js') {
        res.writeHead(200, {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        })
        res.end(`window.__PC_TOKEN__ = ${JSON.stringify(secret)};\n`)
        return
      }
      if (pathname === '/ping.js') {
        res.writeHead(200, {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        })
        res.end('window.__PC_UP = 1;\n')
        return
      }
      if (STATIC_FILES[pathname]) { servePageFile(res, STATIC_FILES[pathname]); return }
      if (pathname === '/' || pathname === '/index.html' || !/\.[a-z0-9]+$/i.test(pathname)) {
        servePageFile(res, 'ui.html')
        return
      }
      sendText(res, 404, 'not found')
    } catch (error) {
      try {
        sendJson(res, 500, {
          ok: false,
          error: { code: 'magpie-proxy-center/error', message: String(error?.message || error) },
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
    token: secret,
    server,
    listening,
    close() {
      state.closed = true
      try { server.close() } catch {}
      try { server.closeAllConnections?.() } catch {}
    },
  }
}
