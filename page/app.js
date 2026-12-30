// 代理中心 page script: talks only to the plugin's own service (same origin
// after page/boot.js navigated here). Every call is a POST carrying the
// per-host token in X-PC-Token; nothing is read from an unauthenticated GET.
'use strict';
(() => {
  const $ = (selector) => document.querySelector(selector)

  const ui = {
    snap: null,
    tab: 'overview',
    busy: 0,
    refreshing: false,
    testAll: false,
    reloading: false,
    routeSig: '',
    routeDraft: {},
    openProfile: null,
    profileText: {},
    logs: null,
    logsAt: 0,
    dismissedError: null,
    confirmDelete: null,
    confirmTimer: 0,
    toastTimer: 0,
  }

  // ── tiny DOM helper (text only: names from subscriptions are untrusted) ──
  function el(tag, props, ...children) {
    const node = document.createElement(tag)
    if (props) {
      for (const [key, value] of Object.entries(props)) {
        if (value === null || value === undefined || value === false) continue
        if (key === 'class') node.className = value
        else if (key === 'text') node.textContent = value
        else if (key === 'disabled') node.disabled = Boolean(value)
        else if (key === 'checked') node.checked = Boolean(value)
        else if (key === 'value') node.value = value
        else if (key === 'onclick') node.addEventListener('click', value)
        else if (key === 'onchange') node.addEventListener('change', value)
        else node.setAttribute(key, value === true ? '' : String(value))
      }
    }
    for (const child of children.flat(Infinity)) {
      if (child === null || child === undefined || child === false) continue
      node.append(child instanceof Node ? child : document.createTextNode(String(child)))
    }
    return node
  }

  function fmtDuration(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return '—'
    const seconds = Math.floor(ms / 1000)
    if (seconds < 60) return `${seconds} 秒`
    const minutes = Math.floor(seconds / 60)
    if (minutes < 60) return `${minutes} 分 ${seconds % 60} 秒`
    const hours = Math.floor(minutes / 60)
    if (hours < 24) return `${hours} 小时 ${minutes % 60} 分`
    return `${Math.floor(hours / 24)} 天 ${hours % 24} 小时`
  }

  function fmtTime(ts) {
    if (!ts) return '—'
    const d = new Date(Number(ts))
    if (Number.isNaN(d.getTime())) return '—'
    const pad = (n) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  }

  function toast(message, isError) {
    const node = $('#toast')
    if (!node) return
    node.textContent = String(message)
    node.className = 'toast' + (isError ? ' err' : '')
    clearTimeout(ui.toastTimer)
    ui.toastTimer = setTimeout(() => { node.className = 'toast hidden' }, isError ? 4800 : 2400)
  }

  // ── API ─────────────────────────────────────────────────────────────────
  function apiUrl(path) {
    const href = location.href.replace(/[?#].*$/, '')
    const base = href.endsWith('/') ? href : href.replace(/[^/]*$/, '')
    return base + path
  }

  function reloadForToken() {
    if (ui.reloading) return
    ui.reloading = true
    // sessionStorage throws in an opaque-origin sandbox, so the loop guard
    // travels in the URL hash instead (kept across location.reload()).
    let last = 0
    try {
      const match = /(?:^|[#&])pcReload=(\d+)/.exec(location.hash || '')
      if (match) last = Number(match[1]) || 0
    } catch {}
    if (Date.now() - last < 10000) {
      toast('页面令牌校验失败，请关闭本页后重新打开', true)
      ui.reloading = false
      return
    }
    try { location.hash = 'pcReload=' + Date.now() } catch {}
    setTimeout(() => location.reload(), 300)
  }

  async function api(path, body) {
    let response
    try {
      response = await fetch(apiUrl(path), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-PC-Token': String(window.__PC_TOKEN__ || '') },
        body: JSON.stringify(body ?? {}),
        cache: 'no-store',
      })
    } catch (error) {
      throw new Error('无法连接本地服务：' + (error?.message || error))
    }
    let data = null
    try { data = await response.json() } catch {}
    if (response.status === 403) {
      reloadForToken()
      throw new Error(data?.error?.message || '页面令牌已失效，正在重新加载…')
    }
    if (!response.ok) throw new Error(data?.error?.message || `HTTP ${response.status}`)
    return data
  }

  async function cmd(action, args) {
    ui.busy += 1
    try {
      const result = await api('api/cmd', { action, args: args || {} })
      if (!result || result.ok !== true) throw new Error(result?.error?.message || '操作失败')
      return result.value
    } finally {
      ui.busy -= 1
    }
  }

  async function run(fn, okMessage, button, busyText) {
    let label = null
    if (button) {
      button.disabled = true
      if (busyText) { label = button.textContent; button.textContent = busyText }
    }
    try {
      const value = await fn()
      if (okMessage) toast(okMessage)
      return value
    } catch (error) {
      toast(String(error?.message || error), true)
      return undefined
    } finally {
      if (button) {
        button.disabled = false
        if (label !== null) button.textContent = label
      }
      try { await refresh() } catch {}
    }
  }

  // ── state refresh ───────────────────────────────────────────────────────
  async function refresh() {
    if (ui.refreshing) return
    ui.refreshing = true
    try {
      const result = await api('api/state', {})
      if (result && result.ok && result.value) {
        ui.snap = result.value
        if (ui.tab === 'logs' && ui.busy === 0) {
          try {
            const logs = await api('api/cmd', { action: 'logs', args: { count: 300 } })
            if (logs && logs.ok) { ui.logs = logs.value.logs || []; ui.logsAt = Date.now() }
          } catch {}
        }
        render()
      }
    } catch (error) {
      const pill = $('#pill')
      if (pill) {
        pill.className = 'pill bad'
        $('#pill-text').textContent = '服务未响应'
      }
    } finally {
      ui.refreshing = false
    }
  }

  // ── render: header & banner ─────────────────────────────────────────────
  function renderHeader() {
    const s = ui.snap.status
    const pill = $('#pill')
    const text = $('#pill-text')
    if (s.running) { pill.className = 'pill ok'; text.textContent = '运行中' }
    else if (s.starting) { pill.className = 'pill warn'; text.textContent = '启动中…' }
    else { pill.className = 'pill'; text.textContent = '已停止' }
  }

  function syncBanner() {
    const banner = $('#banner')
    const err = ui.snap?.status?.lastError || ''
    if (!err) {
      ui.dismissedError = null
      banner.classList.add('hidden')
      return
    }
    if (ui.dismissedError === err) { banner.classList.add('hidden'); return }
    $('#banner-text').textContent = '最近错误：' + err
    banner.classList.remove('hidden')
  }

  // ── render: overview ────────────────────────────────────────────────────
  const MODE_LABEL = { rule: '规则', global: '全局', direct: '直连' }
  const MODE_HINT = {
    rule: '按配置里的 rules 分流：命中的走代理，其余按规则直连或走代理。',
    global: '所有流量都走当前选中的节点（GLOBAL 分组）。',
    direct: '所有流量直连，不经过代理节点。',
  }

  function renderOverview() {
    const s = ui.snap.status
    const version = $('#ov-version')
    version.textContent = s.coreVersion ? 'mihomo v' + s.coreVersion : (s.starting ? '启动中' : '未运行')
    version.className = 'chip' + (s.running ? ' ok' : '')

    const pairs = [
      ['运行状态', s.running ? '运行中' : (s.starting ? '启动中…' : '已停止')],
      ['当前配置', s.activeProfileName || '（未选择）'],
      ['混合代理端口', s.mixedPort ? `127.0.0.1:${s.mixedPort}` : '—'],
      ['控制端口', s.controllerPort ? `127.0.0.1:${s.controllerPort}` : '—'],
      ['已运行', s.uptimeMs ? fmtDuration(s.uptimeMs) : '—'],
      ['平台', `${s.platform || ''} ${s.arch || ''}`.trim() || '—'],
      ['数据目录', s.dataDir || '—'],
    ]
    const frag = document.createDocumentFragment()
    for (const [key, value] of pairs) frag.append(el('dt', null, key), el('dd', null, value))
    $('#ov-facts').replaceChildren(frag)

    $('#btn-start').disabled = Boolean(s.running || s.starting)
    $('#btn-restart').disabled = !(s.running || s.starting)
    $('#btn-stop').disabled = !(s.running || s.starting)

    for (const button of document.querySelectorAll('#mode-seg button')) {
      button.classList.toggle('on', button.dataset.mode === s.mode)
    }
    $('#mode-hint').textContent = MODE_HINT[s.mode] || ''
    $('#chk-takeover').checked = Boolean(s.takeOverMagpie)
    $('#chk-autostart').checked = Boolean(s.autoStart)
    $('#ov-magpie-proxy').textContent = s.magpieProxy || '（未设置）'
  }

  // ── render: profiles ────────────────────────────────────────────────────
  function renderProfiles() {
    const data = ui.snap.profiles
    $('#profile-count').textContent = `${data.profiles.length} 个`
    const list = $('#profile-list')
    if (!data.profiles.length) {
      list.replaceChildren(el('div', { class: 'empty' }, '还没有配置。在上面粘贴订阅链接或 YAML 即可开始。'))
      return
    }
    const rows = data.profiles.map((profile) => {
      const active = profile.id === data.activeId
      const meta = [
        profile.type === 'url' ? '订阅链接' : '本地 YAML',
        `${profile.proxyCount} 个节点`,
        `${profile.groupCount} 个分组`,
        `更新于 ${fmtTime(profile.updatedAt)}`,
      ].join(' · ')
      const actions = el('div', { class: 'actions' })
      if (!active) {
        actions.append(el('button', {
          class: 'btn small', type: 'button',
          onclick: () => run(() => cmd('profiles.activate', { id: profile.id }), `已启用「${profile.name}」`),
        }, '启用'))
      }
      if (profile.type === 'url') {
        actions.append(el('button', {
          class: 'btn small', type: 'button',
          onclick: (event) => run(() => cmd('profiles.update', { id: profile.id }), `已更新「${profile.name}」`, event.currentTarget),
        }, '更新订阅'))
      }
      actions.append(el('button', {
        class: 'btn small', type: 'button',
        onclick: () => toggleProfileView(profile.id),
      }, ui.openProfile === profile.id ? '收起' : '查看'))
      actions.append(el('button', {
        class: 'btn small danger', type: 'button',
        title: '删除这个配置',
        onclick: () => removeProfile(profile),
      }, ui.confirmDelete === profile.id ? '确认删除？' : '删除'))

      const row = el('div', { class: 'item' },
        el('div', { class: 'grow' },
          el('div', { class: 'name' }, profile.name, active ? el('span', { class: 'chip ok' }, '当前使用') : null),
          el('div', { class: 'meta' }, meta),
          profile.url ? el('div', { class: 'meta' }, profile.url) : null,
        ),
        actions,
      )
      if (ui.openProfile === profile.id) {
        const text = ui.profileText[profile.id]
        row.append(el('pre', { class: 'yaml-view' }, text === undefined ? '加载中…' : text))
      }
      return row
    })
    list.replaceChildren(...rows)
  }

  async function toggleProfileView(id) {
    if (ui.openProfile === id) { ui.openProfile = null; render(); return }
    ui.openProfile = id
    render()
    if (ui.profileText[id] === undefined) {
      try {
        const value = await cmd('profiles.read', { id })
        ui.profileText[id] = value.content || ''
      } catch (error) {
        ui.profileText[id] = '读取失败：' + String(error?.message || error)
      }
      if (ui.openProfile === id) render()
    }
  }

  function removeProfile(profile) {
    // window.confirm() is silently blocked in a sandboxed frame without
    // allow-modals, so the second click is the confirmation.
    if (ui.confirmDelete !== profile.id) {
      ui.confirmDelete = profile.id
      clearTimeout(ui.confirmTimer)
      ui.confirmTimer = setTimeout(() => {
        if (ui.confirmDelete === profile.id) { ui.confirmDelete = null; render() }
      }, 5000)
      render()
      return
    }
    clearTimeout(ui.confirmTimer)
    ui.confirmDelete = null
    if (ui.openProfile === profile.id) ui.openProfile = null
    delete ui.profileText[profile.id]
    run(() => cmd('profiles.delete', { id: profile.id }), '已删除')
  }

  // ── render: nodes ───────────────────────────────────────────────────────
  function delayClass(ms) {
    if (!ms) return 'delay'
    if (ms < 150) return 'delay fast'
    if (ms < 400) return 'delay mid'
    return 'delay slow'
  }

  function delayText(ms) {
    return ms ? `${ms} ms` : '—'
  }

  async function testOne(name) {
    try {
      const result = await cmd('proxies.test', { name })
      toast(result.delay ? `${name}：${result.delay} ms` : `${name}：超时或无响应`)
    } catch (error) {
      toast(String(error?.message || error), true)
    }
    try { await refresh() } catch {}
  }

  async function testAll() {
    if (ui.testAll) return
    ui.testAll = true
    renderNodes()
    try {
      const result = await cmd('proxies.testAll')
      toast(`测速完成：${Object.keys(result.results || {}).length} 个节点`)
    } catch (error) {
      toast(String(error?.message || error), true)
    } finally {
      ui.testAll = false
      try { await refresh() } catch {}
    }
  }

  function renderNodes() {
    const s = ui.snap.status
    const px = ui.snap.proxies || { running: false, groups: [] }
    const hint = $('#nodes-hint')
    const testAllButton = $('#btn-test-all')
    testAllButton.disabled = !s.running || ui.testAll
    testAllButton.textContent = ui.testAll ? '测速中…' : '全部测速'

    if (!s.running) hint.textContent = s.starting ? '核心正在启动，请稍候…' : '核心未运行：先在「概览」里启动，或到「配置」添加订阅。'
    else if (px.error) hint.textContent = '读取节点失败：' + px.error
    else hint.textContent = `${(px.groups || []).length} 个分组 · 点击节点切换，点「测」单独测速`

    const box = $('#groups')
    if (!s.running || !px.groups || !px.groups.length) {
      box.replaceChildren(el('article', { class: 'card' },
        el('div', { class: 'empty' }, s.running ? '当前配置里没有可切换的代理分组。' : '核心运行后会在这里列出分组和节点。')))
      return
    }
    const cards = px.groups.map((group) => {
      const selectable = group.type === 'Selector'
      const nodes = (group.nodes || []).map((node) => {
        const current = node.name === group.now
        const main = el('button', {
          class: 'node-main', type: 'button', disabled: !selectable || current,
          title: selectable ? (current ? '当前节点' : '切换到这个节点') : `${group.type} 分组由 mihomo 自动选择`,
          onclick: () => run(() => cmd('proxies.select', { group: group.name, name: node.name }), `「${group.name}」已切换到 ${node.name}`),
        }, el('span', { class: 'node-name' }, node.name), el('span', { class: delayClass(node.delay) }, delayText(node.delay)))
        const test = el('button', {
          class: 'node-test', type: 'button', title: '测试延迟',
          onclick: () => testOne(node.name),
        }, '测')
        return el('div', { class: 'node' + (current ? ' on' : '') }, main, test)
      })
      return el('article', { class: 'card' },
        el('div', { class: 'group-head' },
          el('h2', { style: 'margin:0;font-size:14px' }, group.name),
          el('span', { class: 'chip' }, group.type),
          el('span', { class: 'now' }, '当前：' + (group.now || '—')),
        ),
        el('div', { class: 'nodes' }, nodes.length ? nodes : el('span', { class: 'hint' }, '这个分组里没有节点')),
      )
    })
    box.replaceChildren(...cards)
  }

  // ── render: provider routes ─────────────────────────────────────────────
  function allNodeNames() {
    const groups = ui.snap?.proxies?.groups || []
    const names = []
    const seen = new Set()
    for (const group of groups) {
      for (const node of group.nodes || []) {
        if (!seen.has(node.name)) { seen.add(node.name); names.push(node.name) }
      }
    }
    return names
  }

  function renderRoutes() {
    const box = $('#providers')
    const data = ui.snap.providerRoutes || { providers: [], routes: {} }
    const names = allNodeNames()
    const signature = JSON.stringify([
      data.providers.map((p) => [p.id, p.name, p.off, p.proxy, p.route ? [p.route.node, p.route.port] : null]),
      names,
    ])
    if (signature === ui.routeSig) return
    const active = document.activeElement
    if (active && active.tagName === 'SELECT' && box.contains(active)) return
    ui.routeSig = signature

    if (!data.providers.length) {
      box.replaceChildren(el('article', { class: 'card' },
        el('div', { class: 'empty' }, 'Magpie 的 providers.json 里没有找到供应商。')))
      return
    }
    const running = Boolean(ui.snap.status.running)
    const cards = data.providers.map((provider) => {
      const draft = ui.routeDraft[provider.id] !== undefined ? ui.routeDraft[provider.id] : (provider.route?.node || '')
      const select = el('select', {
        title: '选择要固定的节点',
        onchange: (event) => { ui.routeDraft[provider.id] = event.target.value },
      })
      select.append(el('option', { value: '' }, names.length ? '选择节点…' : '（核心未运行，暂无节点）'))
      for (const name of names) select.append(el('option', { value: name }, name))
      if (draft && !names.includes(draft)) select.append(el('option', { value: draft }, draft + '（当前配置里没有）'))
      select.value = draft

      const apply = el('button', {
        class: 'btn small primary', type: 'button', disabled: !running || !names.length,
        onclick: () => {
          const node = select.value
          if (!node) { toast('先选一个节点', true); return }
          run(async () => {
            await cmd('providerRoutes.set', { provider: provider.id, node })
            ui.routeDraft[provider.id] = node
            ui.routeSig = ''
          }, `「${provider.name}」已分流到 ${node}`, apply)
        },
      }, '应用')
      const clear = el('button', {
        class: 'btn small', type: 'button', disabled: !provider.route,
        onclick: () => run(async () => {
          await cmd('providerRoutes.set', { provider: provider.id, node: '' })
          delete ui.routeDraft[provider.id]
          ui.routeSig = ''
        }, `已清除「${provider.name}」的分流`, clear),
      }, '清除')

      const chips = []
      if (provider.route) chips.push(el('span', { class: 'chip accent' }, `节点：${provider.route.node} · 端口 ${provider.route.port}`))
      else chips.push(el('span', { class: 'chip' }, '未分流'))
      if (provider.off) chips.push(el('span', { class: 'chip' }, '已在 Magpie 停用'))

      return el('article', { class: 'card' },
        el('div', { class: 'provider-row' },
          el('div', { class: 'grow' },
            el('div', { style: 'font-weight:600;word-break:break-word' }, provider.name, ' ', chips),
            el('div', { class: 'meta', style: 'color:var(--muted);font-size:12px;word-break:break-all' },
              `id: ${provider.id} · Magpie 当前 proxy: ${provider.proxy || '（空）'}`),
          ),
          select, apply, clear,
        ),
      )
    })
    box.replaceChildren(...cards)
  }

  // ── render: logs ────────────────────────────────────────────────────────
  function renderLogs() {
    const lines = ui.logs ?? (ui.snap?.status?.logs || [])
    const pre = $('#log-pre')
    const atBottom = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 48
    pre.textContent = lines.length ? lines.join('\n') : '（暂无日志）'
    if (atBottom) pre.scrollTop = pre.scrollHeight
    $('#logs-hint').textContent = `${lines.length} 行${ui.logsAt ? ' · ' + new Date(ui.logsAt).toLocaleTimeString() : ''}`
  }

  async function fetchLogs(count = 300) {
    try {
      const result = await api('api/cmd', { action: 'logs', args: { count } })
      if (result && result.ok) { ui.logs = result.value.logs || []; ui.logsAt = Date.now() }
    } catch (error) {
      toast(String(error?.message || error), true)
    }
    renderLogs()
  }

  // ── render root ─────────────────────────────────────────────────────────
  function render() {
    if (!ui.snap) return
    renderHeader()
    syncBanner()
    if (ui.tab === 'overview') renderOverview()
    else if (ui.tab === 'profiles') renderProfiles()
    else if (ui.tab === 'nodes') renderNodes()
    else if (ui.tab === 'routes') renderRoutes()
    else if (ui.tab === 'logs') renderLogs()
  }

  function setTab(name) {
    ui.tab = name
    for (const button of document.querySelectorAll('#tabs .tab')) button.classList.toggle('active', button.dataset.tab === name)
    for (const panel of document.querySelectorAll('.panel')) panel.classList.toggle('hidden', panel.id !== 'tab-' + name)
    render()
    if (name === 'logs') fetchLogs(300)
  }

  // ── wiring ──────────────────────────────────────────────────────────────
  $('#tabs').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-tab]')
    if (button) setTab(button.dataset.tab)
  })
  $('#btn-refresh').addEventListener('click', () => refresh())
  $('#banner-close').addEventListener('click', () => {
    ui.dismissedError = ui.snap?.status?.lastError || null
    syncBanner()
  })

  $('#btn-start').addEventListener('click', (event) => run(() => cmd('core.start'), '核心已启动', event.currentTarget))
  $('#btn-restart').addEventListener('click', (event) => run(() => cmd('core.restart'), '核心已重启', event.currentTarget))
  $('#btn-stop').addEventListener('click', (event) => run(() => cmd('core.stop'), '核心已停止，Magpie 代理已还原', event.currentTarget))

  $('#mode-seg').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-mode]')
    if (!button) return
    const mode = button.dataset.mode
    run(() => cmd('settings.update', { mode }), `代理模式已切换为「${MODE_LABEL[mode] || mode}」`)
  })
  $('#chk-takeover').addEventListener('change', (event) => {
    const on = event.target.checked
    run(() => cmd('settings.update', { takeOverMagpie: on }), on ? '已开启接管 Magpie 全局代理' : '已关闭接管并还原 Magpie 代理')
  })
  $('#chk-autostart').addEventListener('change', (event) => {
    const on = event.target.checked
    run(() => cmd('settings.update', { autoStart: on }), on ? '已开启自动连接' : '已关闭自动连接')
  })

  function bindProfileButton(group, onClick) {
    const button = group.querySelector('button')
    button.addEventListener('click', () => onClick(button))
    group.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing || event.repeat || !event.target.matches('input')) return
      event.preventDefault()
      button.click()
    })
  }

  bindProfileButton($('#form-url'), (button) => {
    const name = $('#inp-url-name').value.trim()
    const input = $('#inp-url')
    const url = input.value.trim()
    if (!url) return toast('请先填写订阅链接', true)
    if (!input.validity.valid || !/^https?:\/\//i.test(url)) return toast('请输入有效的 HTTP 或 HTTPS 订阅链接', true)
    run(async () => {
      await cmd('profiles.add', { name, url })
      input.value = ''
      $('#inp-url-name').value = ''
    }, '订阅已添加并设为当前配置', button, '下载中…')
  })
  bindProfileButton($('#form-yaml'), (button) => {
    const name = $('#inp-yaml-name').value.trim()
    const content = $('#inp-yaml').value
    if (!content.trim()) { toast('请先粘贴 YAML 配置内容', true); return }
    run(async () => {
      await cmd('profiles.add', { name, content })
      $('#inp-yaml').value = ''
      $('#inp-yaml-name').value = ''
    }, '已保存并设为当前配置', button, '保存中…')
  })

  $('#btn-test-all').addEventListener('click', () => testAll())
  $('#btn-logs-refresh').addEventListener('click', (event) => {
    const button = event.currentTarget
    button.disabled = true
    fetchLogs(300).finally(() => { button.disabled = false })
  })

  setInterval(() => {
    if (document.visibilityState === 'hidden') return
    if (ui.busy > 0 || ui.testAll) return
    refresh()
  }, 2000)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refresh()
  })

  refresh()
})()
