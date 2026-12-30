import { stableVersion, type Issue, type Meter, type Reading, type Snapshot } from './protocol.ts'

const compact = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 4 })
const tiny = new Intl.NumberFormat('zh-CN', { maximumSignificantDigits: 4 })

export function amount(value: number | null): string {
  if (value === null) return '—'
  return Math.abs(value) < 0.01 ? tiny.format(value) : compact.format(value)
}

export function percent(value: number | null): string {
  if (value === null) return '—'
  if (value > 0 && value < 0.01) return '<0.01%'
  if (value < 100 && value >= 99.95) return '<100%'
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
    case 'login': return school ? '学校拒绝了当前授权（401）。请在词元工坊查看剩余用量，按客户端提示登录后刷新。' : '请在 qoder-cn 中执行 /login 后刷新。'
    case 'authPending': return '本地授权尚未就绪。请在词元工坊左下角点账户，查看剩余用量。稍后将自动重试，也可手动刷新。'
    case 'authRead': return '无法读取或识别本地授权。请确认词元工坊和 Orca 使用同一 Windows 用户，再刷新。'
    case 'authExpired': return '本地访问授权已过期。请点词元工坊左下角账户，查看剩余用量，仅在客户端提示时登录。30 秒内自动复查，也可手动刷新。'
    case 'forbidden': return '学校拒绝访问用量（403）。请在词元工坊核对学校服务权限，再刷新。'
    case 'incompatible': return '用量接口要求升级协议（426）。请在词元工坊内查看用量，并检查插件兼容性。'
    case 'missing': return '未找到 Qoder CN CLI，请检查 qoder-cn 安装。'
    case 'blocked': return '学校模型凭据已停用，请在词元工坊检查账号状态。'
    case 'syncing': return '平台快照待更新，暂时无法确定的用量显示为横线。'
    case 'olderSnapshot': return '平台返回了更早的快照。已隐藏预算和限流信息，稍后自动重试。'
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
  if (data.issue === 'authPending') return '待就绪'
  if (data.issue === 'authRead') return '读取失败'
  if (data.issue === 'authExpired') return '授权过期'
  if (data.issue === 'forbidden') return '权限受限'
  if (data.issue === 'incompatible') return '协议不兼容'
  if (data.issue === 'blocked') return '停用'
  if (data.issue === 'syncing' || data.issue === 'olderSnapshot') return '同步中'
  if (data.issue === 'busy') return '繁忙'
  if (data.issue === 'timeout') return '超时'
  if (data.issue === 'network') return '离线'
  return '—'
}

// The smallest known remaining amount is the binding window in TokenWorks.
export function binding(meters: Meter[]): Meter | undefined {
  return meters.filter(m => m.remaining !== null && m.limit !== null && m.limit > 0).sort((a, b) => a.remaining! - b.remaining!)[0]
}

// The first rollover need not release every constraint. Give a time to recheck, never a guarantee.
export function exhaustedBudget(data: Reading, checkedAt: number | null) {
  if (data.cached || data.issue || checkedAt === null) return
  const full = data.meters.filter(m => m.kind === 'window' && m.limit !== null && m.limit > 0 &&
    m.remaining !== null && m.remaining <= 0)
  const resets = full.flatMap(m => m.until === null ? [] : [m.until])
  if (!full.length || resets.some(at => at <= checkedAt)) return
  let when = full.length === 1 ? '重置时间未提供' : '重置时间不全'
  if (resets.length === full.length) {
    const last = Math.ceil(Math.max(...resets) / 1000) * 1000
    const time = chinaTime(last, true, last % 60_000 !== 0)
    const checked = chinaTime(checkedAt, true)
    const sameDay = time.slice(0, 10) === checked.slice(0, 10)
    const sameYear = time.slice(0, 4) === checked.slice(0, 4)
    when = time.slice(sameDay ? 11 : sameYear ? 5 : 0) + ' 后复查'
  }
  return {
    short: (full.length === 1 ? full[0].label : full.length + '档') + '用尽',
    detail: full.length + ' 档已用尽，' + when
  }
}

// Relative to the displayed check, so changing the refresh interval cannot age a snapshot by itself.
export function snapshotAge(updatedAt: number, checkedAt: number | null): string {
  if (checkedAt === null) return ''
  const elapsed = checkedAt - updatedAt
  if (elapsed < 0) return '平台时间晚于本机查询'
  const minutes = Math.floor(elapsed / 60_000)
  if (!minutes) return '与本机查询相差不到 1 分钟'
  if (minutes < 60) return '比本机查询早 ' + minutes + ' 分钟'
  if (minutes >= 1440) return '比本机查询早 ' + Math.floor(minutes / 1440) + ' 天以上'
  return '比本机查询早 ' + Math.floor(minutes / 60) + ' 小时 ' + (minutes % 60) + ' 分钟'
}

export function tone(used: number | null) {
  if (used === null) return 'neutral'
  if (used >= 95) return 'danger'
  return used >= 80 ? 'warning' : 'accent'
}

export function usable(m: Meter, exceeded = false): boolean {
  if (exceeded || m.invalidExpiry) return false
  return m.kind === 'org' ? m.available === true : m.available !== false
}

export function availabilityLabel(m: Meter, exceeded = false): string {
  if (m.available === false) return ' · 不可用'
  if (m.invalidExpiry) return ' · 有效期待核验'
  if (exceeded) return ' · 账号额度已耗尽'
  if (m.kind === 'org') return m.available ? ' · 共享' : ' · 可用性未知'
  return ''
}

// Both fields have already passed the release parser's x.y.z check.
export function newerRelease(versions: Snapshot['versions']): boolean {
  if (!stableVersion(versions?.latest) || !stableVersion(versions.installed)) return false
  const current = versions.installed.split('.').map(Number)
  for (const [index, n] of versions.latest.split('.').map(Number).entries()) {
    if (n !== current[index]) return n > current[index]
  }
  return false
}

// A full shared pool must not hide a usable purchased or dedicated package.
export function creditPackage(q: Reading): Meter | undefined {
  if (q.exceeded) return
  const extras = q.meters.filter(m => m.kind !== 'plan' && m.kind !== 'window' && usable(m) &&
    (m.percent !== null || m.remaining !== null))
  const positive = extras.filter(m => m.remaining !== null && m.remaining > 0)
  const choices = positive.length ? positive : extras
  return choices.find(m => m.kind === 'org') ?? choices[0]
}

function creditText(m: Meter, label: string): string {
  if (m.percent !== null) return (label ? label + ' ' : '') + percent(m.percent)
  if (m.remaining === null) return ''
  return (label || '套餐') + (m.remaining < 0 ? balance(m) : '余 ' + amount(m.remaining))
}

function separateCredits(q: Reading | null): string {
  if (!q) return '…'
  if (q.exceeded) return '已耗尽'
  const plan = q.meters.find(m => m.kind === 'plan' && usable(m))
  const extra = creditPackage(q)
  const parts = [
    plan && creditText(plan, q.meters.length > 1 ? '套餐' : ''),
    extra && creditText(extra, extra.kind === 'org' ? '组织' : extra.kind === 'addon' ? '加购' : '专属')
  ]
  const summary = parts.filter(Boolean).join(' · ')
  if (!summary && q.meters.some(m => m.invalidExpiry)) return '有效期待核验'
  return summary || (q.overall != null ? '总计 ' + percent(q.overall) : shortIssue(q))
}

export function statusItem(state: Snapshot) {
  const { tokenworks: tw, qoder: q } = state
  const main = binding(tw?.meters ?? [])
  const exhausted = tw && exhaustedBudget(tw, state.checkedAt)
  const school = tw?.cached ? '缓存' : tw?.issue === 'login' ? '授权被拒' : !tw || tw.issue ? shortIssue(tw)
    : exhausted ? exhausted.short : main ? main.label + ' ' + percent(main.percent) : '未提供'
  const text = '词元 ' + school + ' | Qoder ' + separateCredits(q)
  const lines = ['已用比例 · 点击查看详情']
  if (exhausted) lines.push('词元　' + exhausted.detail)
  for (const [name, data] of [['词元', tw], ['Qoder CN', q]] as const) {
    if (!data) continue
    if (data.issue) lines.push(name + '　' + issueText(data.issue, name === '词元'))
    if (data.updatedAt) lines.push((data.cached ? '缓存快照 ' : '平台快照 ') + chinaTime(data.updatedAt))
    if (data.retryAt) lines.push('下次尝试 ' + chinaTime(data.retryAt, false, true))
    if (data.meters.length) lines.push(name + '　' + data.meters.map(m => {
      const label = m.label + availabilityLabel(m, data.exceeded)
      if (!usable(m, data.exceeded)) return label
      const value = m.percent === null && m.remaining !== null ? balance(m) : percent(m.percent)
      return label + ' ' + value
    }).join(' / '))
  }
  if (state.checkedAt) lines.push('本机查询 ' + chinaTime(state.checkedAt) + ' · 每 ' + state.interval + ' 分钟')
  const danger = tw?.issue === 'blocked' || (!tw?.cached && main?.remaining != null && main.remaining <= 0) || q?.exceeded
  const warning = tw?.issue || q?.issue || tw?.meters.some(m => (m.percent ?? 0) >= 80) ||
    (q?.overall ?? 0) >= 80 || q?.meters.some(m => usable(m) && (m.percent ?? 0) >= 80)
  return {
    id: 'usage', text: text.slice(0, 64), tooltip: lines.join('\n').slice(0, 256),
    tone: danger ? 'danger' as const : warning ? 'warning' as const : 'neutral' as const
  }
}
