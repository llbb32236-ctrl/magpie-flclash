'use strict'

function createGroupEditor({$, el, icon, cmd, toast, nodeIdentity, snapshot, changed}) {
  const names = new Intl.DisplayNames('zh-Hans', {type:'region'})
  const shortNames = { HK:'香港', MO:'澳门', TW:'台湾' }
  const regionName = code => shortNames[code] || names.of(code) || code
  const dialog = $('#group-dialog')
  const groupName = $('#group-name')
  const error = $('#editor-error')
  const search = $('#member-search')
  const options = $('#region-options')
  const list = $('#member-items')
  const all = $('#member-all')
  const remove = $('#group-delete')
  const save = $('#group-save')
  const apply = $('#group-apply')
  let draft = null
  let opening = false
  let saving = false
  let confirming = false
  let offlineKey = ''

  function resetError() {
    confirming = false
    remove.textContent = '删除'
    error.classList.add('hidden')
  }
  function warn(text) {
    error.textContent = text
    error.classList.remove('hidden')
    error.scrollIntoView({block:'nearest'})
  }
  function matches() {
    const query = search.value.trim().toLowerCase()
    return draft.nodes.filter(node => (draft.kind === 'manual' || draft.regions.has(node.region)) &&
      (!query || (node.name + ' ' + node.type + ' ' + node.region).toLowerCase().includes(query)))
  }
  function isSelected(node) {
    return draft.kind === 'region' ? draft.regions.has(node.region) : draft.members.has(node.name)
  }
  function updateCount(visible) {
    const count = draft.nodes.filter(isSelected).length
    const missing = draft.kind === 'manual' ? draft.members.size - count : 0
    $('#member-count').textContent = (draft.kind === 'region' ? '匹配 ' : '已选 ') + count + ' 个' + (missing ? ' · ' + missing + ' 个已失效' : '')
    all.textContent = visible.length && visible.every(isSelected) ? '取消全选' : search.value ? '全选结果' : '全选'
    all.disabled = !visible.length
    apply.disabled = save.disabled = saving || !count
    remove.disabled = saving
  }
  function renderMembers() {
    const manual = draft.kind === 'manual'
    const visible = matches()
    all.classList.toggle('hidden', !manual)
    const rows = visible.map(node => {
      const identity = nodeIdentity(node.name, node.type)
      const row = el(manual ? 'label' : 'div', {class:'editor-member', title:node.name}, identity.badge,
        el('span',{class:'grow'},identity.text), el('small',null,node.type || '代理'))
      if (manual) {
        row.append(el('input',{type:'checkbox',checked:isSelected(node),'aria-label':node.name,onchange:event=>{
          if (event.currentTarget.checked) draft.members.add(node.name)
          else draft.members.delete(node.name)
          resetError()
          updateCount(visible)
        }}))
      } else row.append(icon('check'))
      return row
    })
    if (manual) {
      const query = search.value.trim().toLowerCase()
      for (const name of draft.members) {
        if (draft.available.has(name) || !name.toLowerCase().includes(query)) continue
        const identity = nodeIdentity(name)
        rows.push(el('div',{class:'editor-member',title:name}, identity.badge, el('span',{class:'grow'},identity.text),
          el('small',null,'已失效'),el('button',{type:'button',class:'text-btn','aria-label':'移除失效节点 ' + name,onclick:()=>{
            draft.members.delete(name)
            resetError()
            renderMembers()
          }},'移除')))
      }
    }
    if (!rows.length) rows.push(el('p',{class:'hint member-empty'},
      !draft.nodes.length ? '暂无可用节点。代理集合需要先启动核心加载。' :
        !manual && !draft.regions.size ? '选择上方地区，预览匹配到的节点' : '未找到匹配节点'))
    list.replaceChildren(...rows)
    list.scrollTop = 0
    updateCount(visible)
  }
  function renderMode() {
    const regional = draft.kind === 'region'
    for (const button of dialog.querySelectorAll('[data-kind]')) {
      button.setAttribute('aria-pressed',String(draft.kind === button.dataset.kind))
    }
    $('#editor-help').textContent = regional
      ? '可多选。按节点名称、地区代码和旗帜匹配，更新订阅后自动纳入新节点。'
      : '只在勾选的节点中自动测速。更新订阅后按名称保留选择，失效节点暂时跳过。'
    options.classList.toggle('hidden',!regional)
    options.replaceChildren(...[...draft.counts].map(([code,count]) => {
      const button = el('button',{type:'button','data-region':code,'aria-pressed':String(draft.regions.has(code))},
        regionName(code), el('span',null,count))
      button.addEventListener('click',()=>{
        if (draft.regions.has(code)) draft.regions.delete(code)
        else draft.regions.add(code)
        button.setAttribute('aria-pressed',String(draft.regions.has(code)))
        if (!draft.named) groupName.value = draft.regions.size ? [...draft.regions].map(regionName).join('、').slice(0,44) + '优选' : ''
        resetError()
        renderMembers()
      })
      return button
    }))
    if (regional && !draft.counts.size) options.append(el('small',null,'未识别出地区，请使用手动勾选。'))
    renderMembers()
  }

  async function open(id) {
    if (opening || saving || document.querySelector('dialog[open]')) return
    const {activeProfileId:profileId, activeProfileName, running, mode} = snapshot().status
    if (!profileId) return toast('请先选择配置',true)
    opening = true
    try {
      const {nodes,groups} = await cmd('groups.catalog',{profileId})
      if (profileId !== snapshot().status.activeProfileId || document.querySelector('dialog[open]')) return
      const group = groups.find(item=>item.id === id)
      if (id && !group) throw new Error('该策略组已不存在，请刷新')
      const counts = new Map()
      for (const {region} of nodes) if (region) counts.set(region,(counts.get(region) || 0) + 1)
      for (const region of group?.regions || []) if (!counts.has(region)) counts.set(region,0)
      draft = {profileId,id,nodes,counts,available:new Set(nodes.map(node=>node.name)),named:Boolean(group),kind:group?.kind || (counts.size ? 'region' : 'manual'),
        regions:new Set(group?.regions), members:new Set(group?.members)}
      groupName.value = group?.name || ''
      $('#group-retest').checked = group?.retest !== false
      search.value = ''
      $('#editor-heading').textContent = group ? '编辑策略组' : '新建策略组'
      $('#editor-caption').textContent = '仅用于「' + activeProfileName + '」 · 由 mihomo 在组内自动选择低延迟节点'
      remove.classList.toggle('hidden',!group)
      apply.classList.toggle('hidden',!running || mode === 'direct')
      save.textContent = running && mode !== 'direct' ? '仅保存' : '保存'
      resetError()
      renderMode()
      dialog.showModal()
      groupName.focus()
      $('.editor-body').scrollTop = 0
    } catch (reason) {
      toast(reason.message,true)
    } finally {
      opening = false
    }
  }

  async function submit(use = false, deleting = false) {
    if (saving || !draft) return
    const name = groupName.value.trim()
    if (!deleting && !name) {
      groupName.focus()
      return warn('请填写策略组名称')
    }
    if (deleting && !confirming) {
      confirming = true
      remove.textContent = '确认删除'
      return warn('删除后无法撤销。如果正在使用此组，会恢复订阅的默认选择。')
    }
    const {profileId,id,kind,regions,members} = draft
    const action = deleting ? 'groups.delete' : 'groups.save'
    const args = deleting ? {profileId,id} : {profileId,id,name,kind,regions:[...regions],members:[...members],use,retest:$('#group-retest').checked}
    saving = true
    dialog.setAttribute('aria-busy','true')
    const button = deleting ? remove : use ? apply : save
    const label = button.textContent
    button.textContent = '应用中…'
    dialog.querySelector('.editor-body').inert = true
    $('#group-retest').disabled = true
    for (const control of dialog.querySelectorAll('button')) control.disabled = true
    try {
      const result = await cmd(action,args)
      dialog.close()
      await changed(result.group?.name)
      toast(deleting ? '已删除策略组' : use ? '已使用「' + name + '」，组内自动优选' : '已保存策略组「' + name + '」')
    } catch (reason) {
      warn(reason.message)
    } finally {
      saving = false
      button.textContent = label
      dialog.removeAttribute('aria-busy')
      dialog.querySelector('.editor-body').inert = false
      $('#group-retest').disabled = false
      for (const control of dialog.querySelectorAll('button')) control.disabled = false
      if (dialog.open) updateCount(matches())
    }
  }
  dialog.addEventListener('cancel', event=>{if (saving) event.preventDefault()})
  groupName.addEventListener('input',()=>{draft.named = Boolean(groupName.value.trim());resetError()})
  for (const button of dialog.querySelectorAll('[data-kind]')) button.addEventListener('click',()=>{
    if (draft.kind === button.dataset.kind) return
    if (button.dataset.kind === 'manual' && !draft.members.size) {
      draft.members = new Set(draft.nodes.filter(isSelected).map(node=>node.name))
    }
    draft.kind = button.dataset.kind
    search.value = ''
    resetError()
    renderMode()
  })
  search.addEventListener('input',renderMembers)
  all.addEventListener('click',()=>{
    const visible = matches()
    const clearing = visible.every(isSelected)
    for (const node of visible) {
      if (clearing) draft.members.delete(node.name)
      else draft.members.add(node.name)
    }
    resetError()
    renderMembers()
  })
  remove.addEventListener('click',()=>submit(false,true))
  save.addEventListener('click',()=>submit(false))
  apply.addEventListener('click',()=>submit(true))
  $('#group-new').addEventListener('click',()=>open())

  function update(group, custom, primary, chooseNode, selecting) {
    const {status,proxies} = snapshot()
    $('#group-new').disabled = !status.activeProfileId || status.starting
    const offline = $('#groups-offline')
    const saved = status.customGroups || []
    const key = JSON.stringify([status.running,status.activeProfileId,saved])
    if (offlineKey !== key) {
      offlineKey = key
      offline.classList.toggle('hidden',status.running || !saved.length)
      offline.replaceChildren(...saved.map(item=>el('button',{class:'btn small',type:'button',onclick:()=>open(item.id)},icon('pencil'),item.name)))
    }
    $('#group-details').classList.toggle('hidden',!custom || !status.running)
    if (!custom || !status.running) return
    const active = proxies.current?.path?.includes(group.name)
    const available = group.nodes.some(node=>node.name !== 'REJECT')
    const usable = primary?.type === 'Selector' && primary.nodes.some(node=>node.name === group.name)
    $('#custom-name').textContent = group.name
    $('#custom-hint').textContent = (custom.kind === 'region' ? '按地区匹配' : '手动勾选') +
      (!available ? ' · 暂无匹配节点' : ' · 按需每 5 分钟测速 · 超时 5 秒 · 切换容差 30 ms' + (custom.retest === false ? '' : ' · 失败立即复测'))
    const failover = status.failover
    const feedback = $('#retest-status')
    const show = custom.retest !== false && failover?.group === group.name && available
    feedback.classList.toggle('hidden', !show)
    if (show) {
      const labels = {testing:'连接失败，正在复测本组…',healthy:'复测完成，当前节点可用',switched:'复测完成，已切换到 ' + failover.current,
        unavailable:'复测未找到可用节点，请检查网络或更换策略组',error:'复测失败，请手动测速或检查核心状态'}
      feedback.textContent = labels[failover.phase] || ''
    }
    const use = $('#group-use')
    use.disabled = Boolean(active || !available || !usable || selecting || status.mode === 'direct')
    use.classList.toggle('in-use',Boolean(active && available))
    use.textContent = status.mode === 'direct' ? '直连模式' : !available ? '无可用节点' : active ? '使用中' : '使用此组'
    use.onclick = () => chooseNode(primary,group.name)
    $('#group-edit').onclick = () => open(custom.id)
  }
  return {update}
}
