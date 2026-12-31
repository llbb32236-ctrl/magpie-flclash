// Magpie plugin host for 代理中心 (magpie-proxy-center).
//
// Magpie loads this module in its Bun host and calls every exported function
// with (input, options). We start a small HTTP service on 127.0.0.1:<port>
// (lib/service.mjs) that serves the real UI and its token-gated API, then
// start (or attach to) mihomo in the background. Magpie's page frame is
// sandboxed (opaque origin, connect-src 'none'), so page/index.html first
// navigates itself to this service: straight to 127.0.0.1 on the desktop, or
// through `magpie.service` (Magpie's reverse proxy under the page token) when
// the window is a browser on another computer (`magpie web`).
import { createService, normalizePort } from './lib/service.mjs'

let host = null
let hostReady = null
let service = null // { port, handle }

function serviceLog(message) {
  const line = `[proxy-center] ${message}`
  try { console.log(line) } catch {}
  if (host) {
    host.logLines.push(`${new Date().toISOString()} ${line}`)
    if (host.logLines.length > 500) host.logLines.splice(0, host.logLines.length - 500)
  }
}

function getHost() {
  return hostReady
}

function ensureService(portValue) {
  const port = normalizePort(portValue)
  if (service && service.port === port) return service
  if (service) { try { service.handle.close() } catch {} }
  const handle = createService({ port, getHost, log: serviceLog, accessKey: process.env.MAGPIE_PROXY_CENTER_KEY })
  service = { port, handle }
  return service
}

let shuttingDown = false
async function shutdown(signal) {
  if (shuttingDown) return
  shuttingDown = true
  serviceLog(`${signal} received, stopping core`)
  try { if (service) service.handle.close() } catch {}
  if (host) {
    host.disposed = true
    try { await host.stopCore() } catch {}
  }
  process.exit(0)
}
try { process.on('SIGTERM', () => { shutdown('SIGTERM') }) } catch {}
try { process.on('SIGINT', () => { shutdown('SIGINT') }) } catch {}

/**
 * Magpie calls every exported function as a plugin: fn(input, options).
 * Export exactly one. It resolves as soon as the local service is listening;
 * mihomo starts (or attaches) in the background so a slow first core download
 * never holds up Magpie's plugin load.
 */
export const ProxyCenterPlugin = async (_input, options = {}) => {
  const opts = options && typeof options === 'object' ? options : {}
  ensureService(opts.port)
  if (!hostReady) {
    hostReady = import('./lib/app.mjs').then(({ ProxyCenterHost }) => {
      if (shuttingDown) throw new Error('插件正在退出')
      host = new ProxyCenterHost()
      host.init(opts).catch(error => {
        host.lastError = String(error?.message || error)
        host.log('init failed: ' + host.lastError)
      })
      return host
    })
    hostReady.catch(() => serviceLog('代理中心初始化失败，请核对 state.json 及目录权限'))
  } else {
    const controller = await hostReady
    controller.applyOptions(opts)
  }
  return {}
}
