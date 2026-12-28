import { failure, type Meter, type Reading } from './protocol.ts'

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Decimal values sometimes arrive as strings. Never coerce null, blanks or booleans to 0.
function numeric(value: unknown): number | null {
  if (typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value.trim())) value = Number(value)
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER
    ? value : null
}

function amount(value: unknown): number | null {
  const n = numeric(value)
  return n !== null && n >= 0 ? n : null
}

function timestamp(raw: unknown): number | null {
  const value = typeof raw === 'string' ? raw.trim() : raw
  const n = numeric(value)
  let ms: number
  if (n !== null) ms = n > 1e12 ? n : n * 1000
  else {
    if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d)?(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)$/i.test(value)) return null
    // Date.parse silently rolls impossible dates such as February 30 into the next month.
    const day = value.slice(0, 10)
    const midnight = Date.parse(day)
    if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== day) return null
    ms = Date.parse(value)
  }
  return Number.isFinite(ms) && ms > 0 && ms < 253_402_272_000_000 ? ms : null
}

function fraction(used: number | null, limit: number | null): number | null {
  if (used === null || !limit) return null
  return amount(used / limit * 100)
}

const UNITS: Record<string, number> = {
  s: 1, m: 60, h: 3600, d: 86400, w: 604800, mo: 2592000, y: 31536000
}

function duration(raw: unknown) {
  const match = typeof raw === 'string' && /^(\d{1,8}(?:\.\d{1,8})?)\s*(mo|[smhdwy])$/.exec(raw.trim().toLowerCase())
  if (!match || Number(match[1]) <= 0) return null
  const seconds = Number(match[1]) * UNITS[match[2]]
  return { seconds, label: seconds === 86400 ? '24h' : match[1] + match[2] }
}

function unsynced(status: unknown, error: unknown, freshness: unknown): boolean {
  return (status != null && status !== 'ok') || (error != null && error !== 'ok') ||
    freshness === 'stale' || freshness === 'pending'
}

// Mirror TokenWorks' budget-window semantics, keeping only display fields. Key and
// account entries can describe the same window. Never add the two amounts together.
export function parseTokenWorks(payload: unknown, now: number = Date.now()): Reading {
  if (!isObject(payload)) return failure('invalid')
  const key = payload.key
  // An explicit revocation overrides a simultaneous outage and invalidates the cache.
  if (isObject(key) && typeof key.status === 'string' &&
      ['inactive', 'disabled', 'blocked', 'suspended', 'revoked', 'expired'].includes(key.status)) {
    return failure('blocked')
  }
  if (payload.status === 'unavailable') return failure('unavailable')
  if (!isObject(key)) return failure('invalid')
  const stale = unsynced(payload.usage_status, payload.error_code, payload.freshness) ||
    ['stale', 'pending', 'syncing', 'error'].includes(String(payload.status))
  const keyPending = unsynced(key.usage_status, key.error_code, key.freshness)
  let pending = stale || keyPending
  const groups: { seconds: number; meter: Meter }[] = []
  function add(node: unknown, isKey: boolean) {
    if (!isObject(node) || node.limit_status === 'unlimited') return
    const period = duration(node.budget_duration)
    const cap = amount(node.max_budget)
    const until = timestamp(node.reset_at)
    const invalidReset = node.reset_at != null && until === null
    const elapsed = (until !== null && until <= now) || node.error_code === 'snapshot_reset_elapsed'
    const unknown = stale || (isKey && keyPending) || elapsed || invalidReset ||
      unsynced(node.status, node.error_code, node.freshness)
    if (unknown) pending = true
    if (!period) {
      if (node.budget_duration != null || cap !== null) pending = true
      return
    }
    if (cap === null || cap === 0) pending = true
    const spend = unknown ? null : amount(isKey ? node.current_spend : node.spend)
    if (spend === null) pending = true
    const existing = groups.find(({ seconds, meter }) => seconds === period.seconds &&
      meter.limit !== null && cap !== null && Math.abs(meter.limit - cap) <= 0.005 &&
      (!meter.until || !until || meter.until === until))
    const previous = existing?.meter
    const limit = cap === null ? null : Math.min(previous?.limit ?? cap, cap)
    const used = previous?.used == null ? spend : spend === null ? previous.used : Math.max(previous.used, spend)
    const meter: Meter = {
      kind: 'window', label: period.label, used, limit, percent: fraction(used, limit),
      remaining: used === null || limit === null ? null : limit - used,
      until: previous?.until ?? (elapsed ? null : until)
    }
    if (existing) existing.meter = meter
    else groups.push({ seconds: period.seconds, meter })
  }
  if (Array.isArray(key.budget_windows)) {
    for (const item of key.budget_windows) add(item, true)
  }
  add(payload.account, false)
  groups.sort((a, b) => a.seconds - b.seconds)
  // Keep the tightest known window even if a malformed feed exceeds the host's 64-row limit.
  if (groups.length > 64) {
    const tightest = groups.reduce((a, b) => (a.meter.remaining ?? Infinity) <= (b.meter.remaining ?? Infinity) ? a : b)
    groups.length = 64
    if (!groups.includes(tightest)) groups[63] = tightest
    pending = true
  }
  const meters = groups.map(g => g.meter)
  // Keep different limits/resets separate, including when the durations match.
  for (const [i, item] of groups.entries()) {
    if (groups.some((other, j) => i !== j && other.seconds === item.seconds)) {
      item.meter.label += ' · ' + (groups.slice(0, i).filter(g => g.seconds === item.seconds).length + 1)
    }
  }
  const rates = isObject(key.rate_limits) ? key.rate_limits : {}
  const staleRates = stale || keyPending || unsynced(rates.status, rates.error_code, rates.freshness)
  const unlimited: NonNullable<Reading['unlimited']> = []
  function rate(name: string, field: 'rpm' | 'parallel' | 'tpm') {
    if (staleRates) return null
    if (Array.isArray(rates.unknown_fields) && rates.unknown_fields.includes(name)) return null
    if (rates[name] === null) unlimited.push(field)
    const n = amount(rates[name])
    return n && Number.isInteger(n) ? n : null
  }
  const result: Reading = {
    meters, updatedAt: timestamp(payload.data_updated_at) ?? timestamp(key.data_updated_at),
    rpm: rate('rpm_limit', 'rpm'), parallel: rate('max_parallel_requests', 'parallel'),
    tpm: rate('tpm_limit', 'tpm'), unlimited
  }
  if (pending) result.issue = 'syncing'
  else if (!meters.length) {
    // A confirmed empty list replaces old tiers. A missing or malformed list is a failed lookup.
    const unlimitedWindow = (node: unknown) => isObject(node) && node.limit_status === 'unlimited'
    if (!Array.isArray(key.budget_windows) || !key.budget_windows.every(unlimitedWindow) ||
        (payload.account != null && !unlimitedWindow(payload.account))) result.issue = 'unavailable'
  }
  return result
}

// Only fixed labels leave the parser, even for organization and dedicated packages.
const PLANS = new Map([
  ['teams', 'Teams'], ['team', 'Teams'], ['pro', 'Pro'], ['pro+', 'Pro+'], ['pro_plus', 'Pro+'],
  ['ultra', 'Ultra'], ['enterprise', 'Enterprise'], ['free', 'Free'], ['trial', 'Trial']
])

export function parseQoder(usage: unknown, now = Date.now()): Reading {
  if (!isObject(usage)) return failure('unavailable')
  const meters: Meter[] = []
  const expiresAt = timestamp(usage.expiresAt)
  const invalidPlanExpiry = usage.expiresAt != null && expiresAt === null
  function add(node: unknown, kind: Meter['kind'], label: string) {
    if (!isObject(node)) return
    if (node.unit != null && !(typeof node.unit === 'string' && /^credits?$/i.test(node.unit))) return
    const limit = amount(kind === 'org' ? node.cap : node.total)
    const used = amount(node.used)
    const remaining = numeric(node.remaining) ?? (limit !== null && used !== null ? limit - used : null)
    const reported = amount(node.percentage)
    const ratio = fraction(used, limit)
    // A rounded endpoint (0 or 100) can hide non-zero use or a positive balance.
    const percent = ratio !== null && ((reported === 0 && ratio > 0) ||
      (reported === 100 && ratio < 100 && remaining !== null && remaining > 0)) ? ratio : reported ?? ratio
    if ([limit, used, remaining, percent].every(v => v === null)) return
    // Only plan credits are bounded by the subscription. An invalid date
    // cannot fall back to a later one or become an undated package.
    const local = timestamp(node.expiresAt)
    const planEnd = kind === 'plan' ? expiresAt : null
    const invalid = (node.expiresAt != null && local === null) || (kind === 'plan' && invalidPlanExpiry)
    const until = invalid ? null : local === null || planEnd === null ? local ?? planEnd : Math.min(local, planEnd)
    const meter: Meter = { kind, label, limit, used, remaining, percent, until }
    if (node.available === false || (local !== null && local <= now) || (planEnd !== null && planEnd <= now)) meter.available = false
    else if (invalid) meter.invalidExpiry = true
    else if (node.available === true) meter.available = true
    meters.push(meter)
  }
  add(usage.userQuota, 'plan', '套餐')
  add(usage.addOnQuota, 'addon', '加购包')
  add(usage.orgResourcePackage, 'org', '组织资源包')
  if (Array.isArray(usage.dedicatedResourcePackages)) {
    usage.dedicatedResourcePackages.slice(0, 32).forEach((item, i) => add(item, 'dedicated', '专属包 ' + (i + 1)))
  }
  const overall = amount(usage.totalUsagePercentage)
  if (!meters.length && overall === null && usage.isQuotaExceeded !== true) return failure('unavailable')
  const result: Reading = { meters, overall, expiresAt }
  const plan = typeof usage.userType === 'string' && PLANS.get(usage.userType.toLowerCase())
  if (plan) result.plan = plan
  if (typeof usage.isQuotaExceeded === 'boolean') result.exceeded = usage.isQuotaExceeded
  return result
}
