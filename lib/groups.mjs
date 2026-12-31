import { randomUUID } from 'node:crypto'
import { defaultPolicy, isNotice } from './api.mjs'
import { DEFAULT_SETTINGS } from './state.mjs'

const aliases = {
  HK:'香港|港岛|港島|港区|港區|Hong[ -]?Kong|HKG',
  US:'美国|美國|美西|美东|美東|美中|洛杉矶|洛杉磯|西雅图|西雅圖|纽约|紐約|硅谷|圣何塞|旧金山|达拉斯|芝加哥|USA|United States|Los Angeles|Seattle|New York|San Jose|San Francisco|Dallas|Chicago|LAX|SJC',
  JP:'日本|东京|東京|大阪|Japan|Tokyo|Osaka|JPN|NRT',
  SG:'新加坡|狮城|獅城|Singapore|SGP',
  TW:'台湾|臺灣|台灣|台北|臺北|Taiwan|Taipei|TWN',
  KR:'韩国|韓國|首尔|首爾|Korea|Seoul|KOR', GB:'英国|英國|伦敦|倫敦|UK|London|Britain|United Kingdom|GBR',
  DE:'德国|德國|法兰克福|法蘭克福|Germany|Frankfurt|DEU', FR:'法国|法國|巴黎|France|Paris|FRA',
  CA:'加拿大|多伦多|温哥华|Canada|Toronto|Vancouver|CAN', AU:'澳大利亚|澳洲|悉尼|雪梨|墨尔本|Australia|Sydney|Melbourne|AUS',
  NL:'荷兰|荷蘭|阿姆斯特丹|Netherlands|Amsterdam|NLD', IN:'印度|孟买|孟買|India|Mumbai|IND',
  BR:'巴西|圣保罗|Brazil|BRA', AE:'阿联酋|迪拜|杜拜|Dubai|UAE', SE:'瑞典|斯德哥尔摩|Sweden|Stockholm',
  MX:'墨西哥|Mexico', ZA:'南非|约翰内斯堡|South Africa', CN:'中国大陆|中国内地|中國大陸|北京|上海|广州|深圳|China|CHN',
  RU:'俄罗斯|俄羅斯|莫斯科|Russia|Moscow|RUS', ID:'印度尼西亚|印尼|雅加达|Indonesia|Jakarta|IDN',
  TH:'泰国|泰國|曼谷|Thailand|Bangkok', VN:'越南|胡志明|Vietnam|VNM', MY:'马来西亚|馬來西亞|吉隆坡|Malaysia|MYS',
  PH:'菲律宾|菲律賓|马尼拉|Philippines|Manila', MO:'澳门|澳門|Macao|Macau', TR:'土耳其|伊斯坦布尔|Turkey|Türkiye',
  FI:'芬兰|芬蘭|赫尔辛基|Finland|Helsinki', CH:'瑞士|苏黎世|Switzerland|Zurich', IT:'意大利|義大利|米兰|Italy|Milan',
  ES:'西班牙|马德里|Spain|Madrid', AR:'阿根廷|Argentina', PL:'波兰|波蘭|Poland', NZ:'新西兰|紐西蘭|New Zealand',
  IE:'爱尔兰|愛爾蘭|Ireland', NO:'挪威|Norway', DK:'丹麦|丹麥|Denmark', PT:'葡萄牙|Portugal', AT:'奥地利|奧地利|Austria',
}
const reserved = new Set(['DIRECT','REJECT','REJECT-DROP','PASS','COMPATIBLE','GLOBAL','DNS','PROXY-CENTER','__PROTO__','CONSTRUCTOR','PROTOTYPE'])
const wrapperName = '代理中心出口'
const flagPattern = /[\u{1F1E6}-\u{1F1FF}]{2}/u
const flagOf = code => [...code].map(letter => String.fromCodePoint(0x1F1E6 + letter.charCodeAt(0) - 65)).join('')
const regionPattern = code => {
  const labels = (aliases[code] || '').split('|').filter(Boolean)
  const asian = labels.filter(label => /\p{Script=Han}/u.test(label))
  const latin = labels.filter(label => !asian.includes(label))
  return [flagOf(code), ...asian, '(^|[^a-zA-Z])(' + [code, ...latin].join('|') + ')([^a-zA-Z]|$)'].join('|')
}
const patterns = Object.keys(aliases).map(code => [code, new RegExp(regionPattern(code), 'i')])

export function regionOf(name) {
  const flag = name.match(flagPattern)?.[0]
  if (flag) return [...flag].map(letter => String.fromCharCode(letter.codePointAt(0) - 0x1F1E6 + 65)).join('')
  if (/印度尼西亚|印度尼西亞/.test(name)) return 'ID'
  return patterns.find(([,pattern]) => pattern.test(name))?.[0] || ''
}

const list = value => Array.isArray(value) ? value : []
const providerNames = source => Object.keys(source['proxy-providers'] || {})
const groupNames = source => list(source['proxy-groups']).map(group => group?.name)
const forbidden = name => reserved.has(name.toUpperCase()) || isNotice(name)

export function groupCatalog(source, providers = {}) {
  const nodes = new Map()
  const policies = new Set(groupNames(source))
  function include(node) {
    const name = node?.name
    if (typeof name !== 'string' || !name.trim() || name.length > 1024 || /[\x00-\x1f\x7f]/.test(name)) return
    if (policies.has(name) || forbidden(name) || nodes.has(name)) return
    const type = String(node.type || '')
    if (/^(direct|reject(-drop)?|pass|dns|compatible|selector|urltest|fallback|loadbalance|relay)$/i.test(type)) return
    nodes.set(name, {name, type, region:regionOf(name)})
  }
  list(source.proxies).forEach(include)
  for (const key of providerNames(source)) {
    const live = providers?.providers?.[key]?.proxies
    const provider = source['proxy-providers'][key]
    const payload = Array.isArray(live) ? live : provider?.override ? [] : list(provider?.payload)
    payload.forEach(include)
  }
  return [...nodes.values()]
}

function validateName(name, source, saved, id) {
  if (!name || name.length > 48 || forbidden(name) || /[\x00-\x1f\x7f,\/\\?#\u202a-\u202e\u2066-\u2069]/.test(name) || name === '.' || name === '..') {
    throw new Error('请输入有效的策略组名称，最多 48 个字符，请避开保留名称和特殊符号')
  }
  const key = name.toLowerCase()
  const taken = [wrapperName, ...groupNames(source), ...providerNames(source), ...list(source.proxies).map(node=>node.name),
    ...saved.filter(group=>group.id !== id).map(group=>group.name)]
  if (taken.some(item=>typeof item === 'string' && item.toLowerCase() === key)) throw new Error('名称与已有节点或策略组重名，请换一个名称')
}

export function makeGroup(input, saved, catalog, source) {
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  const original = input.id ? saved.find(group=>group.id === input.id) : null
  if (input.id && !original) throw new Error('要编辑的策略组不存在')
  if (!original && saved.length >= 64) throw new Error('每份订阅最多可创建 64 个策略组')
  validateName(name, source, saved, input.id)
  if (catalog.some(node=>node.name.toLowerCase() === name.toLowerCase())) throw new Error('名称与订阅节点重名')
  const group = {id:original?.id || randomUUID(),name,kind:input.kind,retest:input.retest ?? original?.retest ?? true}
  if (typeof group.retest !== 'boolean') throw new Error('失败复测选项无效')
  if (input.kind === 'region') {
    const regions = [...new Set(list(input.regions))]
    const known = new Set([...catalog.map(node=>node.region), ...list(original?.regions)])
    if (!regions.length || regions.some(code=>typeof code !== 'string' || !/^[A-Z]{2}$/.test(code))) throw new Error('请选择有效的国家或地区')
    if (!catalog.some(node=>regions.includes(node.region)) || regions.some(code=>!known.has(code))) throw new Error('所选地区没有可用节点')
    group.regions = regions
  } else if (input.kind === 'manual') {
    const members = [...new Set(list(input.members))]
    const known = new Set(catalog.map(node=>node.name))
    const previous = new Set(list(original?.members))
    if (!members.length || !members.some(name=>known.has(name))) throw new Error('请至少选择一个可用节点')
    if (members.some(name=>!known.has(name) && !previous.has(name))) throw new Error('部分节点已失效，请重新选择')
    group.members = members
  } else throw new Error('请选择有效的分组方式')
  return group
}

function providerFilter(group) {
  if (group.kind === 'region') {
    const flags = group.regions.map(flagOf).join('|')
    const pattern = group.regions.map(regionPattern).join('|').replaceAll('[^a-zA-Z]', '[^a-zA-Z🇦-🇿]')
    return '(?i)^[^🇦-🇿]*(' + flags + '|(' + pattern + ')[^🇦-🇿]*$)'
  }
  const escaped = group.members.map(name=>name.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&').replace(/\x60/g, '\\x60'))
  return '^(' + escaped.join('|') + ')$'
}

export function withGroups(source, saved, url = DEFAULT_SETTINGS.delayTestUrl) {
  if (!saved?.length) return source
  const policies = list(source['proxy-groups']).slice()
  const original = defaultPolicy(source)
  const targetIndex = policies.findIndex(group=>group?.name === original && group.type === 'select' && list(group.proxies).length)
  const config = {...source, 'proxy-groups':policies}
  const customNames = saved.map(group=>group.name)
  const inline = groupCatalog({proxies:source.proxies})
  const providers = providerNames(source)
  for (const group of saved) {
    validateName(group.name, source, saved, group.id)
    const selected = new Set(group.kind === 'region' ? group.regions : group.members)
    const proxies = inline.filter(node => selected.has(group.kind === 'region' ? node.region : node.name)).map(node=>node.name)
    const native = {name:group.name,type:'url-test',url,interval:300,tolerance:30,lazy:true,timeout:5000,'empty-fallback':'REJECT'}
    if (providers.length) {
      native.use = providers
      native.filter = providerFilter(group)
      native['exclude-filter'] = '剩余流量|流量剩余|套餐到期|下次重置|流量重置|到期时间|过期时间|已用流量|总流量|(?i:traffic left|remaining traffic|expiry date)'
      native['exclude-type'] = 'Direct|Reject|Dns|Pass'
    }
    if (proxies.length) native.proxies = proxies
    else if (!providers.length) native.proxies = ['REJECT']
    policies.push(native)
  }
  const append = index => {
    const policy = policies[index]
    policies[index] = {...policy,proxies:[...policy.proxies,...customNames]}
  }
  if (targetIndex !== -1) append(targetIndex)
  else {
    const occupied = new Set([...groupNames(source),...list(source.proxies).map(node=>node.name), ...customNames])
    let wrapper = wrapperName
    while (occupied.has(wrapper)) wrapper += ' ·'
    policies.unshift({name:wrapper,type:'select',proxies:[original || 'DIRECT',...customNames]})
    config.rules = list(source.rules).slice()
    const index = config.rules.findIndex(rule=>/^\s*(MATCH|FINAL)\s*,/i.test(rule))
    if (index < 0) config.rules.push('MATCH,' + wrapper)
    else config.rules[index] = config.rules[index].replace(/^(\s*(?:MATCH|FINAL)\s*,)[^,]+/i, '$1' + wrapper)
  }
  const globalIndex = policies.findIndex(group=>group.name === 'GLOBAL' && group.type === 'select' && list(group.proxies).length)
  if (globalIndex !== -1 && original !== 'GLOBAL') append(globalIndex)
  return config
}

export function updateSelection(before, previous, next) {
  const selection = {...before}
  if (previous && previous.name !== next?.name) {
    for (const [key, value] of Object.entries(selection)) {
      if (value !== previous.name) continue
      if (next) selection[key] = next.name
      else delete selection[key]
    }
  }
  return selection
}
