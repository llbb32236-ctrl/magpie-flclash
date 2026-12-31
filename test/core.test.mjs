import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import http from 'node:http'
import { spawn } from 'node:child_process'
import {
  CORE_VERSION, CORE_ASSETS, sha256Hex, platformKey, looksLikePlatformBinary,
  probeFile, extractZipEntry, ensureCoreBinary, pidAlive, terminatePid, waitForCore,
} from '../lib/core.mjs'

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-core-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

const ELF = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.alloc(1024 * 1024)])

function makeZip(name, data, method = 0) {
  const nameBuf = Buffer.from(name, 'utf8')
  const body = method === 8 ? zlib.deflateRawSync(data) : data
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(20, 4)
  local.writeUInt16LE(method, 8)
  local.writeUInt32LE(body.length, 18)
  local.writeUInt32LE(data.length, 22)
  local.writeUInt16LE(nameBuf.length, 26)
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50, 0)
  central.writeUInt16LE(20, 4)
  central.writeUInt16LE(20, 6)
  central.writeUInt16LE(method, 10)
  central.writeUInt32LE(body.length, 20)
  central.writeUInt32LE(data.length, 24)
  central.writeUInt16LE(nameBuf.length, 28)
  const centralSize = central.length + nameBuf.length
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(1, 8)
  eocd.writeUInt16LE(1, 10)
  eocd.writeUInt32LE(centralSize, 12)
  eocd.writeUInt32LE(local.length + nameBuf.length + body.length, 16)
  return Buffer.concat([local, nameBuf, body, central, nameBuf, eocd])
}

test('CORE_ASSETS pins a 64-hex SHA256 for every supported platform at CORE_VERSION', () => {
  assert.equal(CORE_VERSION, '1.19.33')
  assert.deepEqual(Object.keys(CORE_ASSETS).sort(), ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-x64'])
  for (const [key, spec] of Object.entries(CORE_ASSETS)) {
    assert.match(spec.sha256, /^[0-9a-f]{64}$/, key)
    assert.match(spec.binarySha256, /^[0-9a-f]{64}$/, key)
    assert.ok(spec.file.includes(CORE_VERSION), key)
    assert.ok(spec.file.startsWith('mihomo-'), key)
    assert.ok(spec.kind === 'gz' || spec.kind === 'zip', key)
    assert.equal(spec.exe, key.startsWith('win32') ? 'mihomo.exe' : 'mihomo')
  }
  // The linux arm64 archive is a real upstream asset name for this release.
  assert.equal(CORE_ASSETS['linux-arm64'].file, `mihomo-linux-arm64-v${CORE_VERSION}.gz`)
})

test('sha256Hex matches the known SHA256 of "abc"', () => {
  assert.equal(sha256Hex(Buffer.from('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
})

test('platformKey joins platform and arch', () => {
  assert.equal(platformKey('linux', 'arm64'), 'linux-arm64')
  assert.equal(platformKey('win32', 'x64'), 'win32-x64')
})

test('looksLikePlatformBinary recognises ELF, MZ and Mach-O headers only for the matching platform', () => {
  const elf = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.alloc(1024 * 1024)])
  const pe = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(1024 * 1024)])
  const mach = Buffer.alloc(1024 * 1024)
  mach.writeUInt32BE(0xfeedfacf, 0)
  assert.equal(looksLikePlatformBinary(elf, 'linux'), true)
  assert.equal(looksLikePlatformBinary(elf, 'win32'), false)
  assert.equal(looksLikePlatformBinary(elf, 'darwin'), false)
  assert.equal(looksLikePlatformBinary(pe, 'win32'), true)
  assert.equal(looksLikePlatformBinary(pe, 'linux'), false)
  assert.equal(looksLikePlatformBinary(mach, 'darwin'), true)
  assert.equal(looksLikePlatformBinary(mach, 'linux'), false)
  assert.equal(looksLikePlatformBinary(Buffer.alloc(10), 'linux'), false) // too small
})

test('probeFile checks only the header and is false for missing files', (t) => {
  const dir = tempDir(t)
  const elf = path.join(dir, 'elf')
  fs.writeFileSync(elf, ELF)
  assert.equal(probeFile(elf, 'linux'), true)
  assert.equal(probeFile(elf, 'win32'), false)
  assert.equal(probeFile(path.join(dir, 'missing'), 'linux'), false)
  const pe = path.join(dir, 'pe')
  fs.writeFileSync(pe, Buffer.from('MZ\u0000\u0000'))
  assert.equal(probeFile(pe, 'win32'), true)
})

test('extractZipEntry reads stored and deflated entries', () => {
  const data = Buffer.from('mihomo-binary-payload-'.repeat(50))
  assert.deepEqual(extractZipEntry(makeZip('mihomo.exe', data, 0), (n) => n === 'mihomo.exe'), data)
  assert.deepEqual(extractZipEntry(makeZip('dir/mihomo.exe', data, 8), (n) => n.endsWith('.exe')), data)
  assert.throws(() => extractZipEntry(makeZip('other.txt', data, 0), (n) => n.endsWith('.exe')), /没有找到/)
  assert.throws(() => extractZipEntry(Buffer.from('not a zip'), () => true), /无效的 zip/)
})

test('ensureCoreBinary uses an explicit corePath and rejects missing or wrong-format files', async (t) => {
  const dir = tempDir(t)
  const elf = path.join(dir, 'my-mihomo')
  fs.writeFileSync(elf, ELF)
  const trusted = { packageDir: dir, dataDir: dir, settings: { corePath: elf, coreSha256: sha256Hex(ELF) }, platform: 'linux', arch: 'x64' }
  assert.equal(await ensureCoreBinary(trusted), path.resolve(elf))
  await assert.rejects(ensureCoreBinary({ ...trusted, settings: { corePath: elf } }), /SHA256/)
  const modified = Buffer.from(ELF)
  modified[128] = 1
  fs.writeFileSync(elf, modified)
  fs.utimesSync(elf, new Date(1000), new Date(1000))
  await assert.rejects(ensureCoreBinary(trusted), /SHA256/)

  await assert.rejects(
    () => ensureCoreBinary({ packageDir: dir, dataDir: dir, settings: { corePath: path.join(dir, 'nope') }, platform: 'linux', arch: 'x64' }),
    /不存在/,
  )
  const text = path.join(dir, 'readme.txt')
  fs.writeFileSync(text, 'hello')
  await assert.rejects(
    () => ensureCoreBinary({ packageDir: dir, dataDir: dir, settings: { corePath: text }, platform: 'linux', arch: 'x64' }),
    /不是 linux 可执行文件/,
  )
})

test('header-only matches cannot authorize bundled or cached executables', async (t) => {
  const pkg = tempDir(t)
  const data = tempDir(t)
  fs.mkdirSync(path.join(pkg, 'bin'), { recursive: true })
  const bundled = path.join(pkg, 'bin', 'mihomo')
  fs.writeFileSync(bundled, ELF)
  await assert.rejects(ensureCoreBinary({ packageDir: pkg, dataDir: data, platform: 'linux', arch: 'x64' }), /SHA256/)

  const pkg2 = tempDir(t)
  const cache = path.join(data, 'core', 'linux-x64')
  fs.mkdirSync(cache, { recursive: true })
  fs.writeFileSync(path.join(cache, 'mihomo'), ELF)
  let fetched = false
  await assert.rejects(ensureCoreBinary({
    packageDir: pkg2, dataDir: data, settings: {}, platform: 'linux', arch: 'x64',
    fetchImpl: async () => { fetched = true; throw new Error('must not be called') },
  }), /SHA256/)
  assert.equal(fetched, false)
})

test('ensureCoreBinary refuses unsupported platforms without corePath', async (t) => {
  const pkg = tempDir(t)
  const data = tempDir(t)
  await assert.rejects(
    () => ensureCoreBinary({ packageDir: pkg, dataDir: data, settings: {}, platform: 'sunos', arch: 'sparc' }),
    /没有适配/,
  )
})

test('ensureCoreBinary downloads from the official release and rejects a bad SHA256', async (t) => {
  const pkg = tempDir(t)
  const data = tempDir(t)
  let seenUrl = ''
  await assert.rejects(
    () => ensureCoreBinary({
      packageDir: pkg, dataDir: data, settings: {}, platform: 'linux', arch: 'x64',
      fetchImpl: async (url) => {
        seenUrl = String(url)
        return { ok: true, status: 200, arrayBuffer: async () => Buffer.from('tampered core').buffer }
      },
    }),
    /SHA256 校验失败/,
  )
  assert.match(seenUrl, /^https:\/\/github\.com\/MetaCubeX\/mihomo\/releases\/download\/v1\.19\.33\/mihomo-linux-amd64-compatible-v1\.19\.33\.gz$/)
  assert.equal(fs.existsSync(path.join(data, 'core', 'linux-x64', 'mihomo')), false)
})

test('the version endpoint alone cannot mark the core ready before the first group loads', async context => {
  let queries = 0
  const controller = http.createServer((request, response) => {
    if (request.url === '/version') return response.end('{"version":"fixture"}')
    if (request.url === '/proxies/PROXY' && ++queries >= 2) return response.end('{"all":["DIRECT"]}')
    response.writeHead(404)
    response.end('{}')
  })
  await new Promise(resolve => controller.listen(0, '127.0.0.1', resolve))
  context.after(() => controller.close())
  const port = controller.address().port
  assert.equal(await waitForCore({controllerPort:port, mixedPort:port, groupName:'PROXY', timeoutMs:2000}), 'fixture')
  assert.ok(queries >= 2)
})

test('pidAlive and terminatePid end a real child process', async () => {
  assert.equal(pidAlive(process.pid), true)
  assert.equal(pidAlive(null), false)
  assert.equal(pidAlive(-1), false)
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true })
  let exited = false
  child.on('exit', () => { exited = true })
  try {
    assert.ok(child.pid > 0)
    assert.equal(pidAlive(child.pid), true)
    const ok = await terminatePid(child.pid, { graceMs: 1500 })
    assert.equal(ok, true)
    assert.equal(pidAlive(child.pid), false)
    const until = Date.now() + 3000
    while (!exited && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 50))
  } finally {
    try { child.kill() } catch {}
  }
})
