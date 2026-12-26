import { assert, test } from 'orca/testing'
import { parseTokenWorks, parseQoder } from './parse.ts'
import { sessionAccess } from './tokenworks.ts'
import { quotaReply } from './qoder.ts'
import { amount, binding, chinaTime, percent, statusItem } from './display.ts'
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
  assert.match(status.text, /词元 待登录.*Qoder 套餐 100% · 组织 93%/)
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
