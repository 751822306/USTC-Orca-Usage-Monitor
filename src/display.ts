import type { Issue, Meter, Reading, Snapshot } from './protocol.ts'

const compact = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 4 })
const tiny = new Intl.NumberFormat('zh-CN', { maximumSignificantDigits: 4 })

export function amount(value: number | null): string {
  if (value === null) return '—'
  return Math.abs(value) < 0.01 ? tiny.format(value) : compact.format(value)
}

export function percent(value: number | null): string {
  if (value === null) return '—'
  if (value > 0 && value < 0.01) return '<0.01%'
  if (value < 100 && value > 99.95) return '<100%'
  return Number(value.toFixed(value < 1 ? 2 : 1)) + '%'
}

export function chinaTime(at: number, includeYear = false, seconds = false): string {
  const iso = new Date(at + 8 * 3600000).toISOString()
  return iso.slice(includeYear ? 0 : 5, 10) + ' ' + iso.slice(11, seconds ? 19 : 16)
}

export function balance(meter: Meter): string {
  if (meter.remaining === null) return '余额待更新'
  return meter.remaining < 0 ? '超出 ' + amount(-meter.remaining) : '剩余 ' + amount(meter.remaining)
}

export function issueText(issue: Issue, school: boolean): string {
  switch (issue) {
    case 'login': return school ? '请打开词元工坊，确认已登录学校账号后刷新。' : '请在 qoder-cn 中执行 /login 后刷新。'
    case 'missing': return '未找到 Qoder CN CLI，请检查 qoder-cn 安装。'
    case 'blocked': return '学校模型凭据已停用，请在词元工坊检查账号状态。'
    case 'syncing': return '平台快照待更新，暂时无法确定的用量显示为横线。'
    case 'busy': return '学校服务繁忙或限流，请稍后刷新。'
    case 'timeout': return '查询超时，请检查网络后重试。'
    case 'network': return '无法连接学校服务，请检查网络后刷新。'
    case 'unsupported': return '请更新 Qoder CN CLI，或在 qoder-cn 中输入 /usage。'
    case 'invalid': return school ? '无法识别学校额度数据，请到词元工坊核对。' : '无法识别额度数据，请到 qoder-cn 输入 /usage 核对。'
    case 'unavailable': return school ? '学校服务暂未返回预算，请稍后刷新。' : '未取得账号额度。请在 qoder-cn 检查 /login 和 /usage。'
  }
}

function shortIssue(data: Reading | null): string {
  if (!data) return '…'
  if (data.issue === 'login') return '待登录'
  if (data.issue === 'blocked') return '停用'
  if (data.issue === 'syncing') return '同步中'
  return '—'
}

// The smallest known remaining amount is the binding window in TokenWorks.
export function binding(meters: Meter[]): Meter | undefined {
  return meters.filter(m => m.remaining !== null).sort((a, b) => a.remaining! - b.remaining!)[0]
}

export function tone(used: number | null) {
  if (used === null) return 'neutral'
  if (used >= 95) return 'danger'
  return used >= 80 ? 'warning' : 'accent'
}

function separateCredits(q: Reading | null): string {
  if (!q) return '…'
  if (q.exceeded) return '已耗尽'
  const plan = q.meters.find(m => m.kind === 'plan')
  const extra = q.meters.find(m => m.kind === 'org' && m.available !== false && m.percent !== null)
    ?? q.meters.find(m => m.kind !== 'plan' && m.available !== false && m.percent !== null)
  const parts = []
  if (plan?.percent != null) parts.push((extra ? '套餐 ' : '') + percent(plan.percent))
  if (extra) parts.push((extra.kind === 'org' ? '组织 ' : '资源包 ') + percent(extra.percent))
  return parts.join(' · ') || (q.overall != null ? percent(q.overall) : shortIssue(q))
}

export function statusItem(state: Snapshot) {
  const { tokenworks: tw, qoder: q } = state
  const main = binding(tw?.meters ?? [])
  const school = tw?.cached ? '缓存' : tw?.issue !== 'blocked' && main
    ? main.label + ' ' + percent(main.percent) : shortIssue(tw)
  const text = '词元 ' + school + ' | Qoder ' + separateCredits(q)
  const lines = ['已用比例 · 点击查看详情']
  for (const [name, data] of [['词元', tw], ['Qoder CN', q]] as const) {
    if (!data) continue
    if (data.issue) lines.push(name + '　' + issueText(data.issue, name === '词元'))
    if (data.updatedAt) lines.push((data.cached ? '缓存快照 ' : '平台快照 ') + chinaTime(data.updatedAt))
    if (data.retryAt) lines.push('下次尝试 ' + chinaTime(data.retryAt, false, true))
    if (data.meters.length) lines.push(name + '　' + data.meters.map(m => m.label + ' ' + percent(m.percent)).join(' / '))
  }
  if (state.checkedAt) lines.push('本机查询 ' + chinaTime(state.checkedAt) + ' · 每 ' + state.interval + ' 分钟')
  const danger = tw?.issue === 'blocked' || (main?.percent ?? 0) >= 100 || q?.exceeded
  const warning = tw?.issue || q?.issue || (main?.percent ?? 0) >= 80 ||
    (q?.overall ?? 0) >= 80 || q?.meters.some(m => m.available !== false && (m.percent ?? 0) >= 80)
  return {
    id: 'usage', text: text.slice(0, 64), tooltip: lines.join('\n').slice(0, 256),
    tone: danger ? 'danger' as const : warning ? 'warning' as const : 'neutral' as const
  }
}
