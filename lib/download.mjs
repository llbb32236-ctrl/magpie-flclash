import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import http from 'node:http'
import https from 'node:https'
import { gunzipSync, inflateSync, brotliDecompressSync } from 'node:zlib'
import { publicAddress } from './targets.mjs'

export async function resolveAddress(hostname, trusted, signal, resolver = lookup) {
  const host = hostname.replace(/^\[|\]$/g, '')
  if (isIP(host)) {
    if (!trusted && !publicAddress(host)) throw new Error('订阅解析到非公网地址')
    return host
  }
  let abort
  const cancelled = new Promise((resolve, reject) => {
    abort = () => reject(new Error('订阅下载超时'))
    signal.addEventListener('abort', abort, { once: true })
  })
  try {
    signal.throwIfAborted()
    const records = await Promise.race([resolver(host, { all: true }), cancelled])
    if (!records.length || !trusted && records.some(record => !publicAddress(record.address))) {
      throw new Error('订阅解析到非公网地址')
    }
    return (records.find(record => record.family === 4) || records[0]).address
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

export async function requestSubscription(url, { headers, signal, trusted }) {
  const address = await resolveAddress(url.hostname, trusted, signal)
  const encrypted = url.protocol === 'https:'
  const transport = encrypted ? https : http
  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  return new Promise((resolve, reject) => {
    const request = transport.get({
      hostname: address, port: url.port || (encrypted ? 443 : 80),
      path: url.pathname + url.search, headers: { ...headers, host: url.host },
      servername: isIP(hostname) ? '' : hostname,
      agent: false, signal, rejectUnauthorized: true,
    }, response => {
      const status = response.statusCode
      resolve({
        status, ok: status >= 200 && status < 300, body: response,
        headers: { get: name => response.headers[name] },
      })
    })
    request.on('error', reject)
  })
}

export async function boundedText(response, maxBytes) {
  const tooBig = () => new Error('订阅返回内容过大')
  if (Number(response.headers?.get('content-length')) > maxBytes) {
    response.body?.destroy?.()
    throw tooBig()
  }
  if (!response.body) {
    const text = await response.text()
    if (Buffer.byteLength(text) > maxBytes) throw tooBig()
    return text
  }
  const chunks = []
  let count = 0
  for await (const chunk of response.body) {
    count += chunk.byteLength
    if (count > maxBytes) throw tooBig()
    chunks.push(chunk)
  }
  let bytes = Buffer.concat(chunks, count)
  const encoding = response.headers?.get('content-encoding')?.toLowerCase()
  if (encoding && encoding !== 'identity') {
    const inflate = new Map([['gzip', gunzipSync], ['deflate', inflateSync], ['br', brotliDecompressSync]]).get(encoding)
    if (!inflate) throw new Error('订阅压缩格式不支持')
    bytes = inflate(bytes, { maxOutputLength: maxBytes })
    if (bytes.length > maxBytes) throw tooBig()
  }
  return bytes.toString('utf8')
}
