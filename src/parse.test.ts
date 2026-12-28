import { assert, test } from 'orca/testing'
import { parseTokenWorks, parseQoder } from './parse.ts'
import { sessionAccess } from './tokenworks.ts'
import { quotaReply } from './qoder.ts'
import { amount, binding, chinaTime, percent, snapshotAge, statusItem, newerRelease, usable } from './display.ts'
import { failure, type Snapshot } from './protocol.ts'

const now = Date.parse('2026-01-01T00:00:00Z')
const reset = '2026-01-02T00:00:00+08:00'

test('TokenWorks merges matching 24h and 1d budgets and keeps the tighter remaining amount', () => {
  const data = parseTokenWorks({
    data_updated_at: '1767225600',
    key: { name: 'hidden alias', budget_windows: [
      { budget_duration: '3h', current_spend: '2.15', max_budget: '10' },
      { budget_duration: '1d', current_spend: 50, max_budget: 100, reset_at: reset }
    ], rate_limits: { rpm_limit: '30', max_parallel_requests: null } },
    account: { budget_duration: '24h', spend: '54', max_budget: 100, reset_at: Date.parse(reset) }
  }, now)
  assert.equal(data.meters.length, 2)
  assert.equal(data.meters[1].remaining, 46)
  assert.equal(data.meters[1].percent, 54)
  assert.equal(chinaTime(data.meters[1].until!), '01-02 00:00')
  assert.equal(binding(data.meters)?.label, '3h')
  assert.equal(data.updatedAt, now)
  assert.equal(data.rpm, 30)
  assert.equal(data.parallel, null)
  assert.ok(!JSON.stringify(data).includes('hidden alias'))
})

test('different limits remain separate, overspend is preserved, and tiny values stay visible', () => {
  const data = parseTokenWorks({
    key: { budget_windows: [{ budget_duration: '1d', max_budget: 40, current_spend: 42 }] },
    account: { budget_duration: '24h', max_budget: 50, spend: 0 }
  }, now)
  assert.equal(data.meters.length, 2)
  assert.equal(data.meters[0].remaining, -2)
  assert.equal(data.meters[0].percent, 105)
  assert.equal(percent(0.003), '<0.01%')
  assert.equal(amount(0.0009056), '0.0009056')
  assert.equal(percent(0), '0%')
  assert.equal(percent(null), '—')
})

test('TokenWorks does not turn stale, expired or absent usage into zero', () => {
  const data = parseTokenWorks({ key: { budget_windows: [
    { budget_duration: '3h', max_budget: 30, current_spend: 9, status: 'stale' },
    { budget_duration: '12h', max_budget: 70, current_spend: 7, reset_at: now - 1 },
    { budget_duration: '24h', max_budget: 100, current_spend: null },
    { budget_duration: 'untrusted', max_budget: 33, current_spend: 0 }
  ] } }, now)
  assert.equal(data.issue, 'syncing')
  assert.deepEqual(data.meters.map(m => m.used), [null, null, null])
  assert.equal(binding(data.meters), undefined)
  assert.equal(parseTokenWorks({ key: { status: 'revoked' } }).issue, 'blocked')
  assert.equal(parseTokenWorks({ status: 'unavailable' }).issue, 'unavailable')
  assert.equal(parseTokenWorks([]).issue, 'invalid')
})

test('only an unexpired USTC DSH ref is eligible and duplicate refs are rejected', () => {
  const example = {
    issuer: 'https://id.ustc.edu.cn/oidc', clientId: 'test', expiresAt: now / 1000 + 60,
    accessToken: String(now), identity: { sub: 'unit test' }
  }
  const render = (fields = {}) => "    DSH_OIDC_USTC_SESSION: '" + JSON.stringify({ ...example, ...fields }) + "'"
  assert.equal(sessionAccess(render(), now), String(now))
  assert.equal(sessionAccess(render({ issuer: 'https://invalid.example/' }), now), null)
  assert.equal(sessionAccess(render({ expiresAt: now / 1000 }), now), null)
  assert.equal(sessionAccess(render() + '\n' + render(), now), null)
  assert.equal(sessionAccess('invalid yaml', now), null)
})

test('desktop YAML may fold a quoted JSON session, but not into another reference', () => {
  const json = JSON.stringify({
    issuer: 'https://id.ustc.edu.cn/oidc', clientId: 'test', identity: { sub: 'unit test' },
    accessToken: String(now), expiresAt: now / 1000 + 60
  })
  const ref = 'version: 1\nrefs:\n  DSH_OIDC_USTC_SESSION: '
  const folded = "'" + json.replace('unit test', 'unit\n    test') + "'"
  const escaped = JSON.stringify(json).replace('unit test', 'un\\\n    it test')
  assert.equal(sessionAccess(ref + folded, now), String(now))
  assert.equal(sessionAccess(ref + escaped, now), String(now))
  assert.equal(sessionAccess(ref + folded, now + 60_000), null)
  assert.equal(sessionAccess(ref + folded.replace('    test', '  test'), now), null)
  assert.equal(sessionAccess(ref + folded + '\n' + ref + escaped, now), null)
})

test('Qoder keeps plan, purchased, organization and dedicated quotas separate', () => {
  const data = parseQoder({
    userId: 'private', userType: 'teams', totalUsagePercentage: 100, isQuotaExceeded: false,
    userQuota: { total: 100, used: 100, remaining: 0, unit: 'credits' },
    addOnQuota: { total: 5, used: 1, detailUrl: 'private' },
    orgResourcePackage: { cap: 1000, used: 925, remaining: 75, percentage: 93, available: true },
    dedicatedResourcePackages: [{ name: 'private', total: 300, used: 14, remaining: 286 }]
  })
  assert.equal(data.plan, 'Teams')
  assert.equal(data.exceeded, false)
  assert.deepEqual(data.meters.map(m => m.remaining), [0, 4, 75, 286])
  assert.equal(data.meters[2].percent, 93)
  assert.ok(!JSON.stringify(data).includes('private'))
  const state: Snapshot = { tokenworks: failure('login'), qoder: data, interval: 1, checkedAt: now, refreshing: false }
  const status = statusItem(state)
  assert.match(status.text, /词元 授权被拒.*Qoder 套餐 100% · 组织 93%/)
  assert.equal(status.tone, 'warning')
  assert.equal(statusItem({ ...state, qoder: { ...data, exceeded: true } }).tone, 'danger')
})

test('Qoder ignores session totals, missing fields, non-Credits units and arbitrary response strings', () => {
  assert.deepEqual(quotaReply({ session: { total_credits: 152 } }), failure('unavailable'))
  assert.deepEqual(quotaReply({ usage: null, usage_error: 'not_logged_in' }), failure('login'))
  assert.deepEqual(quotaReply({ usage_error: 'private details' }), failure('unavailable'))
  assert.deepEqual(parseQoder({ userQuota: { unit: 'tokens', used: 10 } }), failure('unavailable'))
  const partial = parseQoder({ userType: 'private', userQuota: { total: 22 } })
  assert.equal(partial.plan, undefined)
  assert.equal(partial.meters[0].used, null)
  assert.equal(partial.meters[0].remaining, null)
  assert.equal(partial.meters[0].percent, null)
})

test('stale root metadata cannot expose current spend, balance or stale rate promises', () => {
  for (const flag of [{ status: 'syncing' }, { error_code: 'snapshot_stale' }, { freshness: 'pending' }]) {
    const data = parseTokenWorks({ ...flag, key: {
      budget_windows: [{ budget_duration: '2h', max_budget: 30, current_spend: 20 }],
      rate_limits: { rpm_limit: 10, max_parallel_requests: null }
    } }, now)
    assert.equal(data.issue, 'syncing')
    assert.equal(data.meters[0].used, null)
    assert.equal(data.meters[0].remaining, null)
    assert.equal(data.rpm, null)
    assert.deepEqual(data.unlimited, [])
  }
})

test('disabled keys suppress amounts and limits, including account and rate fields', () => {
  assert.deepEqual(parseTokenWorks({
    key: { status: 'disabled', rate_limits: { rpm_limit: 10 },
      budget_windows: [{ budget_duration: '3h', max_budget: 10, current_spend: 3 }] },
    account: { budget_duration: '1d', max_budget: 100, spend: 8 }
  }, now), failure('blocked'))
})

test('invalid resets cannot promise spendable amounts while older windows without resets still work', () => {
  const row = { budget_duration: '2h', max_budget: 10, current_spend: 3 }
  for (const reset_at of ['bad', '2026-01-02T00:00:00', '2026-02-30T00:00:00Z', 0, -1, false]) {
    const data = parseTokenWorks({ key: { budget_windows: [{ ...row, reset_at }] } }, now)
    assert.equal(data.issue, 'syncing')
    assert.equal(data.meters[0].used, null)
    assert.equal(binding(data.meters), undefined)
  }
  for (const reset_at of [null, undefined, ' ' + reset + ' ', '2026-01-01T16:00:00.000000000Z',
    Date.parse(reset) / 1000, Date.parse(reset)]) {
    const data = parseTokenWorks({ key: { budget_windows: [{ ...row, reset_at }] } }, now)
    assert.equal(data.issue, undefined)
    assert.equal(data.meters[0].remaining, 7)
    assert.equal(data.meters[0].until, reset_at == null ? null : Date.parse(reset))
  }
})

test('a missing or malformed window list is distinct from an explicit empty snapshot', () => {
  for (const key of [{}, { budget_windows: 'bad' }, { budget_windows: [{}] }]) {
    assert.equal(parseTokenWorks({ key }, now).issue, 'unavailable')
  }
  const account = { budget_duration: '24h', max_budget: 10, spend: 2 }
  assert.equal(parseTokenWorks({ key: { budget_windows: [] }, account }, now).meters[0].remaining, 8)
})

test('conflicting resets split matching periods and a zero limit never drives status', () => {
  const data = parseTokenWorks({ key: { budget_windows: [
    { budget_duration: '1d', current_spend: 8, max_budget: 20, reset_at: now + 5000 },
    { budget_duration: '1h', current_spend: 0, max_budget: 0 },
    { budget_duration: '4h', current_spend: 8, limit_status: 'unlimited' }
  ] }, account: { budget_duration: '24h', spend: 10, max_budget: 20, reset_at: now + 6000 } }, now)
  assert.deepEqual(data.meters.map(m => m.remaining), [0, 12, 10])
  assert.equal(binding(data.meters)?.remaining, 10)
  assert.equal(binding(data.meters)?.label, '24h · 2')
  assert.equal(percent(99.95), '<100%')
})

test('rounded boundary percentages do not hide tiny spend or a positive balance', () => {
  const q = parseQoder({
    userQuota: { used: 1, total: 100000, percentage: 0 },
    orgResourcePackage: { used: 99999, cap: 100000, percentage: 100, available: true }
  })
  assert.deepEqual(q.meters.map(m => percent(m.percent)), ['<0.01%', '<100%'])
})

test('expired and unconfirmed shared credits cannot replace the plan in the status bar', () => {
  for (const fields of [{ available: false }, { available: true, expiresAt: now }, {}]) {
    const qoder = parseQoder({
      userQuota: { total: 100, used: 50 },
      orgResourcePackage: { cap: 500, used: 425, ...fields }
    }, now)
    const item = statusItem({ qoder, tokenworks: null, interval: 1, refreshing: false, checkedAt: now })
    assert.match(item.text, /Qoder 套餐 50%$/)
    assert.equal(item.tone, 'neutral')
  }
})

test('bad Qoder expiry data cannot turn into spendable plan or package credits', () => {
  for (const expiresAt of [0, -1, false, ' ', 'private-value', '2026-02-30T00:00:00Z', '2026-01-02T12:00:00', 1e20]) {
    const bad = { used: 1, total: 10, cap: 10, available: true, expiresAt }
    const qoder = parseQoder({ expiresAt: now + 60_000, userQuota: bad, orgResourcePackage: bad,
      addOnQuota: bad, dedicatedResourcePackages: [bad] }, now)
    assert.equal(qoder.meters.length, 4)
    assert.ok(qoder.meters.every(m => !usable(m) && m.until === null && m.used === 1 && m.limit === 10))
    assert.ok(!JSON.stringify(qoder).includes('private-value'))
    const item = statusItem({ qoder, tokenworks: null, interval: 1, checkedAt: now, refreshing: false })
    assert.match(item.text, /Qoder 有效期待核验$/)
    assert.ok(!item.tooltip.includes('剩余'))
  }
})

test('only a missing plan expiry inherits the account time, leaving independent packages alone', () => {
  const userQuota = { total: 10, used: 5 }
  for (const expiresAt of [null, undefined]) {
    const [legacy] = parseQoder({ userQuota: { ...userQuota, expiresAt } }, now).meters
    assert.ok(usable(legacy))
    const [plan, extra] = parseQoder({ userQuota: { ...userQuota, expiresAt }, expiresAt: now, addOnQuota: userQuota }, now).meters
    assert.equal(plan.until, now)
    assert.equal(usable(plan), false)
    assert.equal(usable(extra), true)
  }
  const qoder = parseQoder({ expiresAt: 'broken', userQuota, orgResourcePackage: {
    cap: 30, used: 3, available: true, expiresAt: now + 1
  } }, now)
  assert.equal(usable(qoder.meters[0]), false)
  assert.match(statusItem({ qoder, tokenworks: null, interval: 1, checkedAt: now, refreshing: false }).text, /Qoder 组织 10%$/)
})

test('a valid plan deadline cannot outlive its subscription and explicit denials still win', () => {
  for (const [expiresAt, end] of [[now + 5000, now + 1], [now + 1, now + 5000]]) {
    const data = { expiresAt, userQuota: { remaining: 10, expiresAt: end },
      addOnQuota: { remaining: 4, expiresAt: 'invalid', available: false } }
    const [plan, addon] = parseQoder(data, now).meters
    assert.equal(plan.until, now + 1)
    assert.equal(usable(plan), true)
    assert.equal(usable(parseQoder(data, now + 1).meters[0]), false)
    assert.equal(addon.available, false)
    assert.equal(addon.invalidExpiry, undefined)
  }
})

test('the public release hint compares versions numerically and never guesses missing versions', () => {
  assert.equal(newerRelease({ installed: '1.2.9', latest: '1.2.10' }), true)
  assert.equal(newerRelease({ installed: '1.3.1', latest: '1.2.10' }), false)
  assert.equal(newerRelease({ installed: '2.0.1', latest: '2.0.1' }), false)
  assert.equal(newerRelease({ installed: null, latest: '2.0.1' }), false)
})

test('available balances outrank exhausted packages without summing or inferring account exhaustion', () => {
  const userQuota = { total: 20, used: 20 }
  const orgResourcePackage = { cap: 50, used: 50, available: true }
  const item = (fields: object) => statusItem({ qoder: parseQoder({ userQuota, orgResourcePackage, ...fields }, now),
    tokenworks: null, checkedAt: now, interval: 1, refreshing: false })
  assert.match(item({ addOnQuota: { remaining: 5 } }).text, /套餐 100% · 加购余 5$/)
  assert.match(item({ addOnQuota: { total: 20, used: 5, expiresAt: now } }).text, /套餐 100% · 组织 100%$/)
  assert.match(item({ addOnQuota: { remaining: 0 }, dedicatedResourcePackages: [
    { remaining: 4, available: false }, { total: 50, used: 2 }
  ] }).text, /专属 4%$/)
  assert.match(item({ orgResourcePackage: { ...orgResourcePackage, used: 10 },
    addOnQuota: { remaining: 100 } }).text, /组织 20%$/)
  assert.match(item({ isQuotaExceeded: true, addOnQuota: { remaining: 10 } }).text, /Qoder 已耗尽$/)
})

test('budget recheck ignores unrelated later resets and never extrapolates from stale or unknown balances', () => {
  const full = { budget_duration: '1h', current_spend: 5, max_budget: 5, reset_at: now + 60_000 }
  const open = { budget_duration: '1d', current_spend: 1, max_budget: 40, reset_at: now + 600_000 }
  const item = (rows: object[], flags = {}) => statusItem({
    tokenworks: parseTokenWorks({ ...flags, key: { budget_windows: rows } }, now),
    qoder: null, checkedAt: now, interval: 1, refreshing: false
  })
  assert.match(item([open, full]).tooltip, /08:01 后复查/)
  assert.match(item([{ ...full, reset_at: now + 86_400_001 }]).tooltip, /01-02 08:00:01 后复查/)
  assert.match(item([{ ...full, reset_at: '2027-01-01T00:00:00Z' }]).tooltip, /2027-01-01 08:00 后复查/)
  assert.ok(!item([full], { freshness: 'stale' }).tooltip.includes('后复查'))
  assert.ok(!item([{ ...full, current_spend: null }]).tooltip.includes('后复查'))
  assert.ok(!item([{ ...full, reset_at: now }]).tooltip.includes('后复查'))
  assert.ok(!item([{ ...full, max_budget: 0 }]).tooltip.includes('后复查'))
})

test('snapshot age uses the local check and never reports a negative age', () => {
  assert.equal(snapshotAge(now, null), '')
  assert.equal(snapshotAge(now + 1, now), '平台时间晚于本机查询')
  assert.match(snapshotAge(now, now + 59_999), /不到 1 分钟/)
  assert.match(snapshotAge(now, now + 60_000), /早 1 分钟/)
  assert.match(snapshotAge(now, now + 3_660_000), /早 1 小时 1 分钟/)
  assert.match(snapshotAge(now, now + 172_800_000), /早 2 天以上/)
})
