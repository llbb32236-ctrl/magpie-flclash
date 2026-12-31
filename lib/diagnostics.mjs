import fs from 'node:fs'
import { secureExistingFile } from './state.mjs'

const LOG_LIMIT = 4 * 1024 * 1024
const TAIL_LIMIT = 256 * 1024

export function publicEndpoint(input) {
  if (!input || typeof input !== 'string') return ''
  if (/^direct$/i.test(input)) return input
  try {
    const url = new URL(input)
    return url.host ? url.protocol + '//' + url.host : '已设置'
  } catch {
    return '已设置'
  }
}

export function scrub(input) {
  return String(input ?? '').slice(0, 8192)
    .replace(/\b(?:https?|socks(?:4a?|5h?)?|ss|ssr|trojan|vmess|vless|hysteria2?):\/\/[^\s"'<>]+/gi,
      match => /^(?:https?|socks[^:]*):/i.test(match) ? publicEndpoint(match) : '[已隐藏节点链接]')
    .replace(/\b(?:bearer|basic)\s+[^\s"',;]+/gi, '[已隐藏凭据]')
    .replace(/(["']?\b(?:access[_-]?token|token|secret|api[_-]?key|password|passwd|authorization|cookie|private-key|uuid|x-pc-key|x-pc-token)\b["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;&]+)/gi, '$1[已隐藏]')
    .replace(/\b(?:sk-|ghp_|github_pat_)[a-zA-Z0-9_-]{12,}/g, '[已隐藏密钥]')
}

export function openCoreLog(file) {
  let length = secureExistingFile(file) ? fs.statSync(file).size : 0
  const open = () => {
    const stream = fs.createWriteStream(file, { flags: 'a', mode: 0o600 })
    stream.on('error', () => {})
    return stream
  }
  let stream = open()
  let closed = false
  return {
    write(line) {
      if (closed) return
      const bytes = Buffer.byteLength(line)
      if (length + bytes > LOG_LIMIT) {
        try {
          fs.renameSync(file, file + '.1')
          stream.end()
          stream = open()
          length = 0
        } catch { return }
      }
      length += bytes
      stream.write(line)
    },
    end() {
      closed = true
      stream.end()
    },
  }
}

export function readLogTail(file, count, fallback) {
  const max = Math.min(300, Math.max(1, Math.trunc(Number(count)) || 120))
  let fd
  try {
    if (!secureExistingFile(file)) return fallback.slice(-max).map(scrub)
    fd = fs.openSync(file, 'r')
    const { size } = fs.fstatSync(fd)
    const start = Math.max(0, size - TAIL_LIMIT)
    const buffer = Buffer.alloc(size - start)
    const bytes = fs.readSync(fd, buffer, 0, buffer.length, start)
    const lines = buffer.toString('utf8', 0, bytes).split(/\r?\n/)
    if (start) lines.shift()
    return lines.filter(Boolean).slice(-max).map(scrub)
  } catch {
    return fallback.slice(-max).map(scrub)
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}
