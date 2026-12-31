// Locating, verifying, downloading, spawning and stopping the mihomo core.
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import zlib from 'node:zlib'
import net from 'node:net'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { apiRequest, mihomoVersion } from './api.mjs'

export const CORE_VERSION = '1.19.33'

// SHA256 of the official release archives (MetaCubeX/mihomo v1.19.33).
export const CORE_ASSETS = {
  'linux-x64': {
    file: `mihomo-linux-amd64-compatible-v${CORE_VERSION}.gz`,
    binarySha256: '817f50b3ac6a8b1c4360c5cf2961906057f3a883d970ebbcb0028a01632b620f',
    kind: 'gz', exe: 'mihomo',
    sha256: '386508bfb1c72c43b6a0eda73708ecdce82546581b0ebcb16366c53757c622b6',
  },
  'linux-arm64': {
    file: `mihomo-linux-arm64-v${CORE_VERSION}.gz`,
    binarySha256: '8c73570d9a5f388bc2f58eee0b347ccfab84fb3cf1a0f8f2cf5eac7005fbcdc0',
    kind: 'gz', exe: 'mihomo',
    sha256: 'ba408b317080ee265c46cb923a50018c1b82cbd708551cdd46a1e3e307396187',
  },
  'darwin-arm64': {
    file: `mihomo-darwin-arm64-v${CORE_VERSION}.gz`,
    binarySha256: 'f3e8ae41397c08cbf900ce1f7c8a168285d29954e9bca5d84d69a2b2561adfe9',
    kind: 'gz', exe: 'mihomo',
    sha256: '060b64b0f2c9a310831db0fe4adb2878de67bfa606c311813c1f13966aa504b6',
  },
  'darwin-x64': {
    file: `mihomo-darwin-amd64-v${CORE_VERSION}.gz`,
    binarySha256: 'f036d657e73f53d3c9171fddf9cf4f559acca9391311292f01d2c7564c299d58',
    kind: 'gz', exe: 'mihomo',
    sha256: '551ae54ef8d77a5e21f7a8185a59b441fb13a0fb0514fcdef5ca2816f6f50015',
  },
  'win32-x64': {
    file: `mihomo-windows-amd64-compatible-v${CORE_VERSION}.zip`,
    binarySha256: '926bfea2ce48a247d6a7ce4cf641980e416202d5e40fe4ee5c949089ace0e197',
    kind: 'zip', exe: 'mihomo.exe',
    sha256: '7aaf636a4f2172dcd8ec34ac4f52797b059195e5afd6409508c963e545f8864d',
  },
}

export function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

export function platformKey(platform = process.platform, arch = process.arch) {
  return `${platform}-${arch}`
}

export function looksLikePlatformBinary(buf, platform = process.platform) {
  if (!buf || buf.length < 1024 * 1024) return false
  if (platform === 'win32') return buf[0] === 0x4d && buf[1] === 0x5a // MZ
  if (platform === 'darwin') {
    if (buf.length < 4) return false
    const m = buf.readUInt32BE(0)
    return m === 0xfeedfacf || m === 0xcffaedfe || m === 0xcafebabe || m === 0xbebafeca
  }
  return buf[0] === 0x7f && buf.toString('latin1', 1, 4) === 'ELF'
}

/** Cheap header probe for an on-disk candidate (reads only the first 4 bytes). */
export function probeFile(file, platform = process.platform) {
  let fd = null
  try {
    fd = fs.openSync(file, 'r')
    const head = Buffer.alloc(4)
    if (fs.readSync(fd, head, 0, 4, 0) < 4) return false
    const isMach = [0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca].includes(head.readUInt32BE(0))
    const isElf = head[0] === 0x7f && head.toString('latin1', 1, 4) === 'ELF'
    const isMz = head[0] === 0x4d && head[1] === 0x5a
    if (platform === 'win32') return isMz
    if (platform === 'darwin') return isMach
    return isElf
  } catch {
    return false
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd) } catch {}
    }
  }
}

/** Extract one entry from a zip (stored or deflate), for the Windows asset. */
export function extractZipEntry(zip, match) {
  let eocd = -1
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65536); i -= 1) {
    if (zip.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('无效的 zip 文件（找不到目录结尾）')
  const count = zip.readUInt16LE(eocd + 10)
  let off = zip.readUInt32LE(eocd + 16)
  for (let n = 0; n < count; n += 1) {
    if (off + 46 > zip.length || zip.readUInt32LE(off) !== 0x02014b50) throw new Error('损坏的 zip 目录')
    const method = zip.readUInt16LE(off + 10)
    const compSize = zip.readUInt32LE(off + 20)
    const nameLen = zip.readUInt16LE(off + 28)
    const extraLen = zip.readUInt16LE(off + 30)
    const commentLen = zip.readUInt16LE(off + 32)
    const localOff = zip.readUInt32LE(off + 42)
    const name = zip.toString('utf8', off + 46, off + 46 + nameLen)
    if (match(name)) {
      if (zip.readUInt32LE(localOff) !== 0x04034b50) throw new Error('损坏的 zip 本地头')
      const lNameLen = zip.readUInt16LE(localOff + 26)
      const lExtraLen = zip.readUInt16LE(localOff + 28)
      const start = localOff + 30 + lNameLen + lExtraLen
      const data = zip.subarray(start, start + compSize)
      return method === 0 ? Buffer.from(data) : zlib.inflateRawSync(data)
    }
    off += 46 + nameLen + extraLen + commentLen
  }
  throw new Error('zip 中没有找到 mihomo 可执行文件')
}

async function verifyBinary(file, platform, expected) {
  if (!/^[0-9a-f]{64}$/i.test(expected || '')) throw new Error('需要管理员提供有效的核心文件 SHA256')
  const stat = await fsp.lstat(file)
  if (!stat.isFile() || stat.size > 256 * 1024 * 1024 || !probeFile(file, platform)) {
    throw new Error('核心不是 ' + platform + ' 可执行文件')
  }
  const digest = crypto.createHash('sha256')
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 1024 * 1024 })) digest.update(chunk)
  if (digest.digest('hex') !== expected.toLowerCase()) {
    throw new Error('mihomo 文件 SHA256 校验失败，未启动。请使用官方版本或由管理员核对 coreSha256')
  }
  return file
}

export async function ensureCoreBinary({
  packageDir, dataDir, settings = {}, platform = process.platform, arch = process.arch,
  fetchImpl = globalThis.fetch, log = () => {},
}) {
  const key = platformKey(platform, arch)
  const spec = CORE_ASSETS[key]
  const corePath = typeof settings.corePath === 'string' ? settings.corePath.trim() : ''
  if (corePath) {
    if (!fs.existsSync(corePath)) throw new Error('corePath 指向的文件不存在')
    return verifyBinary(await fsp.realpath(corePath), platform, settings.coreSha256 || spec?.binarySha256)
  }
  const binName = platform === 'win32' ? 'mihomo.exe' : 'mihomo'
  const bundled = path.join(packageDir, 'bin', binName)
  if (fs.existsSync(bundled)) return verifyBinary(bundled, platform, settings.coreSha256 || spec?.binarySha256)

  if (!spec) throw new Error(`没有适配 ${key} 的核心，请用插件选项 corePath 指定 mihomo 可执行文件`)
  const cache = path.join(dataDir, 'core', key)
  const destDir = path.join(cache, CORE_VERSION)
  const dest = path.join(destDir, spec.exe)
  if (fs.existsSync(dest)) return verifyBinary(dest, platform, spec.binarySha256)
  const legacy = path.join(cache, spec.exe)
  if (fs.existsSync(legacy)) return verifyBinary(legacy, platform, spec.binarySha256)

  if (typeof fetchImpl !== 'function') throw new Error('当前运行时没有 fetch，无法下载核心；请用 corePath 指定')
  const url = `https://github.com/MetaCubeX/mihomo/releases/download/v${CORE_VERSION}/${spec.file}`
  log(`正在下载 mihomo v${CORE_VERSION} 核心（${key}）…`)
  const res = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(180000) })
  if (!res || !res.ok) throw new Error(`下载 mihomo 核心失败（HTTP ${res ? res.status : '无响应'}）：${url}`)
  const raw = Buffer.from(await res.arrayBuffer())
  const got = sha256Hex(raw)
  if (got !== spec.sha256) throw new Error(`mihomo 核心 SHA256 校验失败：期望 ${spec.sha256}，实际 ${got}`)

  let bin
  try {
    bin = spec.kind === 'gz'
      ? zlib.gunzipSync(raw)
      : extractZipEntry(raw, (name) => !name.endsWith('/') && /mihomo.*\.exe$/i.test(path.basename(name)))
  } catch (error) {
    throw new Error(`解压 mihomo 核心失败：${error?.message || error}`)
  }
  if (!looksLikePlatformBinary(bin, platform) || sha256Hex(bin) !== spec.binarySha256) {
    throw new Error('解压后的 mihomo 核心 SHA256 校验失败')
  }

  await fsp.mkdir(destDir, { recursive: true, mode: 0o700 })
  const tmp = dest + '.tmp-' + crypto.randomUUID()
  await fsp.writeFile(tmp, bin, { flag: 'wx', mode: 0o700 })
  try {
    await fsp.rename(tmp, dest)
  } finally {
    await fsp.unlink(tmp).catch(() => {})
  }
  log(`mihomo 核心已就绪：${dest}（${(bin.length / 1048576).toFixed(1)} MB）`)
  return dest
}

/**
 * Start mihomo detached. stdout/stderr are piped to onLog (the connection log
 * shown in the page); the child is unref'd so it does not pin the event loop.
 */
export function spawnMihomo({ binary, dataDir, configPath, onLog, onExit }) {
  const args = ['-d', dataDir, '-f', configPath]
  const allowed = new Set(['PATH', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'LANG', 'LC_ALL', 'TZ', 'SSL_CERT_DIR', 'SSL_CERT_FILE', 'GOMAXPROCS', 'GOMEMLIMIT'])
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => allowed.has(name.toUpperCase())))
  const child = spawn(binary, args, {
    env,
    cwd: dataDir,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderrTail = ''
  const attach = (stream, isError) => {
    if (!stream) return
    stream.setEncoding('utf8')
    let buf = ''
    stream.on('data', (chunk) => {
      buf += chunk
      let idx
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).replace(/\r$/, '')
        buf = buf.slice(idx + 1)
        if (!line.trim()) continue
        try { onLog?.(line) } catch {}
        if (isError) stderrTail = (stderrTail + line + '\n').slice(-2000)
      }
    })
  }
  attach(child.stdout, false)
  attach(child.stderr, true)
  child.on('exit', (code, signal) => {
    try { onExit?.(code, signal) } catch {}
  })
  child.on('error', (error) => {
    try { onLog?.(`spawn error: ${error?.message || error}`) } catch {}
  })
  try { child.unref() } catch {}
  return { child, getStderrTail: () => stderrTail }
}

function listenerReady(port) {
  return new Promise(resolve => {
    const socket = net.createConnection({ host: '127.0.0.1', port })
    const finish = ready => {
      socket.destroy()
      resolve(ready)
    }
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
    socket.setTimeout(500, () => finish(false))
  })
}

export async function waitForCore({ controllerPort, mixedPort, groupName, routePorts = [], secret, child, getStderrTail = () => '', timeoutMs = 30000 }) {
  const deadline = Date.now() + timeoutMs
  let lastError = null
  let pollMs = 35
  while (Date.now() < deadline) {
    if (child && (child.exitCode !== null || child.signalCode)) {
      const tail = getStderrTail().trim().split('\n').slice(-3).join(' | ')
      throw new Error(`mihomo 启动后立即退出（code=${child.exitCode}）${tail ? '：' + tail : ''}`)
    }
    try {
      const version = await mihomoVersion(controllerPort, secret, 1000)
      if (version && (!mixedPort || await listenerReady(mixedPort))) {
        if (groupName) {
          const group = await apiRequest(controllerPort, secret, 'GET', '/proxies/' + encodeURIComponent(groupName), undefined, 1500)
          if (!Array.isArray(group.all)) throw new Error('策略组尚未就绪')
        }
        if (!routePorts.length || (await Promise.all(routePorts.map(listenerReady))).every(Boolean)) return version
      }
    } catch (error) {
      lastError = error
    }
    await delay(pollMs)
    pollMs = Math.min(300, Math.ceil(pollMs * 1.6))
  }
  throw new Error(`等待 mihomo 就绪超时（${Math.round(timeoutMs / 1000)}s）${lastError ? '：' + lastError.message : ''}`)
}

export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

export async function terminatePid(pid, { graceMs = 2500 } = {}) {
  if (pid === process.pid || pid === 1) return false
  if (!pidAlive(pid)) return true
  try { process.kill(pid, 'SIGTERM') } catch {}
  const until = Date.now() + graceMs
  while (Date.now() < until) {
    if (!pidAlive(pid)) return true
    await delay(100)
  }
  try { process.kill(pid, 'SIGKILL') } catch {}
  await delay(100)
  return !pidAlive(pid)
}
