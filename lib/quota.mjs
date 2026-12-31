const GB = 1024 ** 3
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null

export function readUserInfo(header) {
  if (!header || typeof header !== 'string') return null
  const fields = {}
  for (const part of header.slice(0, 4096).split(/[;,]/)) {
    const match = /^\s*(upload|download|total|expire)\s*=\s*(\d+)\s*$/i.exec(part)
    if (!match) continue
    const value = count(Number(match[2]))
    if (value !== null) fields[match[1].toLowerCase()] = value
  }
  return Object.keys(fields).length ? fields : null
}

function parseBytes(value, unit) {
  const power = ['B','KB','MB','GB','TB','PB'].indexOf(unit.toUpperCase().replace('I',''))
  return power < 0 ? null : count(Math.round(Number(value) * 1024 ** power))
}

function noticeDetails(notices) {
  const result = {}
  for (const notice of notices) {
    if (typeof notice !== 'string') continue
    const text = notice.slice(0, 300)
    const expiry = /(?:套餐到期|到期时间|过期时间|expir(?:e[sd]?|y))\D{0,16}(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/i.exec(text)
    if (expiry) {
      const [, year, month, day] = expiry.map(Number)
      const date = new Date(year, month - 1, day, 23, 59, 59)
      if (date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day) result.expiresAt = date.getTime()
    }
    const field = /剩余流量|流量剩余|traffic left|remaining traffic/i.test(text) ? 'remaining'
      : /已用流量|已使用流量|traffic used|used traffic/i.test(text) ? 'used'
      : /总流量|流量总计|套餐总量|total traffic/i.test(text) ? 'total' : null
    if (!field) continue
    const amounts = [...text.matchAll(/(\d+(?:\.\d+)?)\s*([KMGTPE]?i?B)\b/gi)]
    if (!amounts.length) continue
    result[field] = parseBytes(amounts[0][1], amounts[0][2])
    if (amounts.length > 1 && text.includes('/')) result.total = parseBytes(amounts[1][1], amounts[1][2])
  }
  return result
}

export function quotaSummary(profile, liveNotices = []) {
  const raw = profile.userInfo || {}
  const notes = noticeDetails([...(Array.isArray(profile.notices) ? profile.notices : []), ...liveNotices])
  const expires = count(raw.expire)
  const time = expires ? (expires < 1e11 ? expires * 1000 : expires) : 0
  const expiresAt = time && time <= 8640000000000000 ? time : notes.expiresAt || null
  let used = count(raw.upload) !== null && count(raw.download) !== null
    ? count(raw.upload + raw.download) : notes.used ?? null
  const inferred = used !== null && notes.remaining != null ? count(used + notes.remaining) : null
  const reportedTotal = count(raw.total) || notes.total || inferred || null
  const manualTotal = count(profile.manualTotal) || null
  const total = reportedTotal || manualTotal
  if (total && used === null && notes.remaining != null && total >= notes.remaining) used = total - notes.remaining
  const remaining = total && used !== null ? Math.max(0, total - used) : notes.remaining ?? null
  const percent = total && used !== null ? Math.min(100, Math.floor(used / total * 100)) : null
  return { total, used, remaining, percent, expiresAt, reportedTotal, manualTotal }
}

export function setTotal(profile, totalGB) {
  if (totalGB === null) {
    delete profile.manualTotal
    return
  }
  const total = Number.isFinite(totalGB) && count(Math.round(totalGB * GB))
  if (!total) throw new Error('请输入有效的套餐总量')
  const quota = quotaSummary({ ...profile, manualTotal: null })
  if (quota.remaining !== null && !quota.reportedTotal && total < quota.remaining) throw new Error('套餐总量不能小于已知剩余流量')
  profile.manualTotal = total
}
