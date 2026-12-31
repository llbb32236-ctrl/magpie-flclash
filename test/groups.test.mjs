import test from 'node:test'
import assert from 'node:assert/strict'
import { readUserInfo, quotaSummary, setTotal } from '../lib/quota.mjs'
import { regionOf, groupCatalog, makeGroup, withGroups, updateSelection } from '../lib/groups.mjs'

const GB = 1024 ** 3

test('the subscription usage header is read field by field', () => {
  const header = 'upload=1024; download=2048; total=1073741824; expire=1799999999'
  assert.deepEqual(readUserInfo(header), { upload: 1024, download: 2048, total: 1073741824, expire: 1799999999 })
  assert.equal(readUserInfo('upload=abc'), null)
  assert.equal(readUserInfo('total=-1'), null)
  assert.equal(readUserInfo(null), null)
})

test('the plan usage becomes a used share of the total', () => {
  const quota = quotaSummary({ userInfo: { upload: 10 * GB, download: 20 * GB, total: 100 * GB, expire: 1799999999 } })
  assert.equal(quota.used, 30 * GB)
  assert.equal(quota.total, 100 * GB)
  assert.equal(quota.remaining, 70 * GB)
  assert.equal(quota.percent, 30)
  assert.equal(quota.reportedTotal, 100 * GB)
  assert.ok(quota.expiresAt > 0)
})

test('the notices of a subscription are used when the header is missing', () => {
  const quota = quotaSummary({ notices: ['剩余流量：8 GB', '已用流量：12 GB'] })
  assert.equal(quota.used, 12 * GB)
  assert.equal(quota.remaining, 8 * GB)
  assert.equal(quota.total, 20 * GB)
  assert.equal(quota.percent, 60)
})

test('a plan size set by hand is stored, checked and removable', () => {
  const profile = { notices: ['剩余流量：100 GB'] }
  assert.throws(() => setTotal(profile, 50), /套餐总量不能小于已知剩余流量/)
  setTotal(profile, 200)
  assert.equal(profile.manualTotal, 200 * GB)
  const quota = quotaSummary(profile)
  assert.equal(quota.total, 200 * GB)
  assert.equal(quota.used, 100 * GB)
  assert.equal(quota.percent, 50)
  setTotal(profile, null)
  assert.equal('manualTotal' in profile, false)
})

const SOURCE = {
  proxies: [
    { name: '🇺🇸 US 洛杉矶 01', type: 'ss' },
    { name: '🇭🇰 HK 香港 01', type: 'ss' },
    { name: '剩余流量：8 GB', type: 'ss' },
  ],
  'proxy-groups': [
    { name: '主线路', type: 'select', proxies: ['🇺🇸 US 洛杉矶 01', '🇭🇰 HK 香港 01'] },
  ],
  rules: ['MATCH,主线路'],
}

test('a node name tells its region, and usage lines are no nodes', () => {
  assert.equal(regionOf('🇺🇸 US 洛杉矶 01'), 'US')
  assert.equal(regionOf('香港 01'), 'HK')
  assert.equal(regionOf('🇯🇵 日本 东京 01'), 'JP')
  assert.equal(regionOf('普通节点'), '')
  const catalog = groupCatalog(SOURCE)
  assert.deepEqual(catalog.map(node => node.name), ['🇺🇸 US 洛杉矶 01', '🇭🇰 HK 香港 01'])
  assert.deepEqual(catalog.map(node => node.region), ['US', 'HK'])
})

test('a group is saved by region or by hand, never with an unusable name', () => {
  const catalog = groupCatalog(SOURCE)
  const group = makeGroup({ name: '美国优选', kind: 'region', regions: ['US'] }, [], catalog, SOURCE)
  assert.equal(group.kind, 'region')
  assert.deepEqual(group.regions, ['US'])
  assert.equal(group.retest, true)
  assert.ok(group.id)
  const manual = makeGroup({ name: '自选', kind: 'manual', members: ['🇭🇰 HK 香港 01'] }, [], catalog, SOURCE)
  assert.deepEqual(manual.members, ['🇭🇰 HK 香港 01'])
  assert.throws(() => makeGroup({ name: '主线路', kind: 'region', regions: ['US'] }, [], catalog, SOURCE), /重名/)
  assert.throws(() => makeGroup({ name: '空组', kind: 'region', regions: ['ZZ'] }, [], catalog, SOURCE), /没有可用节点/)
  assert.throws(() => makeGroup({ name: '空组', kind: 'manual', members: [] }, [], catalog, SOURCE), /至少选择一个/)
})

test('the own group joins the default policy group without touching the rules', () => {
  const group = makeGroup({ name: '美国优选', kind: 'region', regions: ['US'] }, [], groupCatalog(SOURCE), SOURCE)
  const config = withGroups(SOURCE, [group])
  const own = config['proxy-groups'].find(entry => entry.name === '美国优选')
  assert.equal(own.type, 'url-test')
  assert.deepEqual(own.proxies, ['🇺🇸 US 洛杉矶 01'])
  assert.equal(own.tolerance, 30)
  const policy = config['proxy-groups'].find(entry => entry.name === '主线路')
  assert.ok(policy.proxies.includes('美国优选'))
  assert.deepEqual(config.rules, ['MATCH,主线路'])
  assert.equal(SOURCE['proxy-groups'].length, 1)
})

test('a group without a select default gets its own wrapper group', () => {
  const source = {
    proxies: [{ name: '🇺🇸 US 洛杉矶 01', type: 'ss' }],
    'proxy-groups': [{ name: '自动', type: 'url-test', proxies: ['🇺🇸 US 洛杉矶 01'] }],
    rules: ['MATCH,自动'],
  }
  const group = makeGroup({ name: '美国优选', kind: 'region', regions: ['US'] }, [], groupCatalog(source), source)
  const config = withGroups(source, [group])
  const wrapper = config['proxy-groups'][0]
  assert.equal(wrapper.type, 'select')
  assert.ok(wrapper.proxies.includes('美国优选'))
  assert.match(config.rules[0], /^MATCH,/)
})

test('a renamed group moves the selection, a deleted one drops it', () => {
  const before = { 主线路: '美国优选' }
  const renamed = updateSelection(before, { id: '1', name: '美国优选' }, { id: '1', name: '美区优选' })
  assert.deepEqual(renamed, { 主线路: '美区优选' })
  const removed = updateSelection(before, { id: '1', name: '美国优选' }, null)
  assert.deepEqual(removed, {})
  assert.deepEqual(updateSelection(before, null, null), before)
})
