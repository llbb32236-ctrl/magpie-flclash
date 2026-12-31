import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { publicEndpoint, scrub, readLogTail, openCoreLog } from '../lib/diagnostics.mjs'

test('proxy addresses and log messages omit user information, query strings and credentials', () => {
  assert.equal(publicEndpoint('socks5://user:placeholder@localhost:1080/path?q=fixture'), 'socks5://localhost:1080')
  assert.equal(publicEndpoint('http://127.0.0.1:7890'), 'http://127.0.0.1:7890')
  const clean = scrub('https://example.org/placeholder?token=placeholder password="placeholder" Authorization: Bearer placeholder')
  assert.doesNotMatch(clean, /placeholder/)
  assert.match(clean, /example.org/)
  assert.equal(scrub('ok').length, 2)
})

test('log reads are capped, support rotation and retain the latest complete lines', async context => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-log-'))
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'core.log')
  fs.writeFileSync(file, 'line\n'.repeat(900000))
  assert.equal(readLogTail(file, 100000, []).length, 300)
  const writer = openCoreLog(file)
  writer.write('latest\n')
  writer.end()
  for (let attempts = 0; attempts < 50 && !readLogTail(file, 2, []).includes('latest'); attempts++) {
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.ok(fs.existsSync(file + '.1'))
  assert.deepEqual(readLogTail(file, 2, []), ['latest'])
  assert.deepEqual(readLogTail(path.join(dir,'missing'), 1, ['old', 'token=placeholder']), ['token=[已隐藏]'])
})
