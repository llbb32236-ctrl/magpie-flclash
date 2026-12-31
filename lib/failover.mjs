import http from 'node:http'
import { apiRequest, isNotice } from './api.mjs'

const failure = /^\[(?:TCP|UDP)\]\s+dial\s+(.+?)\s+-->\s+.+?\s+error:\s*/i
const groupTypes = new Set(['Selector','URLTest','Fallback'])
const blocked = new Set(['DIRECT','COMPATIBLE','REJECT','REJECT-DROP','PASS','DNS'])

export function failureTarget(message, proxies, groups) {
  const match = typeof message === 'string' && failure.exec(message)
  if (!match || !proxies) return null
  const dial = match[1]
  let name = ''
  for (const key of Object.keys(proxies)) {
    if (key.length > name.length && dial.startsWith(key+' ') && groupTypes.has(proxies[key]?.type)) name = key
  }
  const seen = new Set()
  while (name && !seen.has(name) && Object.hasOwn(proxies,name)) {
    seen.add(name)
    const entry = proxies[name]
    if (!entry || !groupTypes.has(entry.type) || !entry.now || blocked.has(entry.now)) return null
    if (groups.some(item=>item.name === name && item.retest !== false)) {
      if (entry.type !== 'URLTest' || isNotice(entry.now) || !entry.all?.includes(entry.now)) return null
      return {group:name,node:entry.now}
    }
    name = entry.now
  }
  return null
}

export class FailureWatch {
  constructor() {
    this.context = null
    this.latest = null
  }
  start({port,secret,url,groups,mode}) {
    this.stop()
    if (!port || !secret || mode === 'direct' || !groups?.some(group=>group.retest !== false)) return
    const context = {port,secret,url,groups,recent:new Map(),inflight:new Set(),checking:false,backoff:600}
    this.context = context
    this.listen(context)
  }
  status() {
    if (this.latest && this.latest.at + 60000 < Date.now()) return null
    return this.latest
  }
  stop() {
    const context = this.context
    this.context = this.latest = null
    if (!context) return
    clearTimeout(context.timer)
    context.request?.destroy()
  }
  listen(context) {
    if (this.context !== context) return
    const request = http.get({
      host:'127.0.0.1',port:context.port,agent:false,path:'/logs?level=warning',
      headers:{Authorization:'Bearer ' + context.secret},
    }, response=>{
      response.on('error',()=>request.destroy())
      if (response.statusCode !== 200 || this.context !== context) { response.destroy(); return }
      context.backoff = 600
      let tail = ''
      response.setEncoding('utf8')
      response.on('data',chunk=>{
        const lines = (tail + chunk).split('\n')
        tail = lines.pop()
        if (tail.length > 32768) tail = ''
        for (const line of lines) {
          if (this.context !== context || !line || line.length > 32768) continue
          try {
            const event = JSON.parse(line)
            if (event.type === 'warning' || event.type === 'error') void this.onFailure(context,event.payload)
          } catch {}
        }
      })
    })
    request.on('error',()=>request.destroy())
    request.once('close',()=>{
      if (this.context !== context) return
      context.timer = setTimeout(()=>this.listen(context),context.backoff)
      context.timer.unref()
      context.backoff = Math.min(12000,context.backoff*2)
    })
    context.request = request
  }
  async onFailure(context,message) {
    if (this.context !== context || context.checking || typeof message !== 'string' || !failure.test(message)) return
    context.checking = true
    const get = (endpoint,timeout=2000) => apiRequest(context.port,context.secret,'GET',endpoint,undefined,timeout)
    let target
    try {
      const {proxies} = await get('/proxies')
      if (this.context !== context) return
      target = failureTarget(message,proxies,context.groups)
      if (!target || context.inflight.has(target.group)) return
      const previous = context.recent.get(target.group)
      if (previous?.node === target.node && Date.now()-previous.at < 10000) return
      context.inflight.add(target.group)
      context.recent.set(target.group,{node:target.node,at:Date.now()})
    } catch { return } finally { context.checking = false }
    const record = (phase,current) => {
      if (this.context === context) this.latest = {...target,phase,current,at:Date.now()}
    }
    record('testing',target.node)
    try {
      const path = encodeURIComponent(target.group)
      const result = await get('/group/' + path + '/delay?timeout=5000&url=' + encodeURIComponent(context.url),7000)
      if (this.context !== context) return
      if (!Object.keys(result).length) return record('unavailable',null)
      await apiRequest(context.port,context.secret,'DELETE','/proxies/'+path,undefined,1800)
      if (this.context !== context) return
      const {now} = await get('/proxies/' + path)
      if (!now || !Object.hasOwn(result,now)) record('unavailable',null)
      else record(now === target.node ? 'healthy' : 'switched',now)
    } catch (error) {
      record(error.status === 504 ? 'unavailable' : 'error',null)
    } finally {
      context.inflight.delete(target.group)
    }
  }
}
