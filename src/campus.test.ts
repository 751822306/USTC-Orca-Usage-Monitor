import { assert, test } from 'orca/testing'
import { campusSync } from './campus.ts'
import { parseTokenWorks } from './parse.ts'
import { readUsage, retryDelay } from './tokenworks.ts'
import { statusItem } from './display.ts'
import { failure, type Reading } from './protocol.ts'

const start = Date.UTC(2026, 0, 1)
const signal = new AbortController().signal

function sample(duration: string, until = start + 100_000) {
  return parseTokenWorks({
    data_updated_at: start - 3000,
    key: { budget_windows: [{ budget_duration: duration, max_budget: 100, current_spend: 30, reset_at: until }] }
  }, start)
}

test('successful responses cache for one minute and replace obsolete windows without changing snapshot time', async () => {
  let now = start
  let calls = 0
  const source = campusSync(async () => ++calls === 1 ? sample('4h') : sample('90m'), undefined, () => now)
  const first = await source.read(signal)
  assert.equal(first.validAt, start)
  assert.equal(source.next(3), start + 100_000)
  now += 59_999
  assert.equal((await source.read(signal)).validAt, start)
  assert.equal(calls, 1)
  now++
  const second = await source.read(signal)
  assert.equal(calls, 2)
  assert.deepEqual(second.meters.map(m => m.label), ['90m'])
  assert.equal(second.updatedAt, start - 3000)
  assert.equal(second.validAt, now)
})

test('failure and timeout preserve a labeled reading but cannot carry spend past a reset', async () => {
  let now = start
  let calls = 0
  const source = campusSync(async () => {
    if (++calls === 1) return sample('1w')
    if (calls === 2) return { ...failure('busy'), retryAfterMs: 90_000 }
    if (calls === 3) throw Object.assign(new Error('hidden'), { name: 'TimeoutError' })
    return sample('1d', start + 200_000)
  }, undefined, () => now)
  await source.read(signal)
  now += 60_000
  const offline = await source.read(signal)
  assert.equal(offline.cached, true)
  assert.equal(offline.retryAt, now + 90_000)
  assert.equal(offline.validAt, start)
  assert.equal(offline.updatedAt, start - 3000)
  assert.equal(offline.meters[0].remaining, 70)
  assert.match(statusItem({ tokenworks: offline, qoder: null, checkedAt: now, interval: 1, refreshing: false }).text, /词元 缓存/)
  assert.equal(source.next(1), start + 100_000)
  now = start + 100_000
  const reset = await source.read(signal)
  assert.equal(reset.meters[0].remaining, null)
  assert.equal(reset.meters[0].used, null)
  assert.equal(calls, 2)
  now = start + 150_000
  const timed = await source.read(signal)
  assert.equal(timed.issue, 'timeout')
  assert.equal(timed.retryAt, now + 15_000)
  assert.equal(timed.meters[0].used, null)
  assert.ok(!JSON.stringify(timed).includes('hidden'))
  now += 15_000
  const recovered = await source.read(signal)
  assert.equal(recovered.meters[0].label, '24h')
  assert.equal(recovered.cached, undefined)
  assert.equal(recovered.retryAt, undefined)
})

test('a login change, sign-out or access rejection discards any cached data', async () => {
  let now = start
  let scope: string | null = 'first'
  let reply: Reading = sample('7h')
  const source = campusSync(async () => reply, async () => scope, () => now)
  await source.read(signal)
  scope = 'second'
  reply = failure('network')
  const error = await source.read(signal)
  assert.deepEqual(error.meters, [])
  assert.equal(error.retryAt, start + 5000)
  now += 5000
  reply = sample('2h')
  await source.read(signal)
  now += 60_000
  reply = failure('login')
  assert.deepEqual((await source.read(signal)).meters, [])
  scope = null
  assert.deepEqual(await source.read(signal), failure('authPending'))
})

test('Retry-After accepts integer seconds or HTTP dates and bounds excessive or invalid hints', async () => {
  assert.equal(retryDelay('120', start), 120_000)
  assert.equal(retryDelay(new Date(start + 30_000).toUTCString(), start), 30_000)
  assert.equal(retryDelay('999999', start), 600_000)
  for (const s of [null, '', '-1', '1.5', 'never', '0', new Date(start).toUTCString()]) {
    assert.equal(retryDelay(s, start), undefined)
  }
  const res = await readUsage(new Response('{"error":"llm_usage_unavailable","other":"hidden"}',
    { status: 503, headers: { 'Retry-After': '42' } }))
  assert.deepEqual(res, { ...failure('unavailable'), retryAfterMs: 42_000 })
  assert.equal((await readUsage(new Response('{"error":"llm_usage_busy"}', { status: 502 }))).issue, 'busy')
  assert.equal((await readUsage(new Response('bad', { status: 429 }))).issue, 'busy')
  assert.equal((await readUsage(new Response('bad', { status: 401 }))).issue, 'login')
  assert.equal((await readUsage(new Response(' '.repeat(262145)))).issue, 'invalid')
})

test('a server hint on success may postpone even a manual refresh', async () => {
  let now = start
  let count = 0
  const source = campusSync(async () => {
    count++
    return { ...sample('3d', start + 800_000), retryAfterMs: 180_000 }
  }, undefined, () => now)
  await source.read(signal)
  now += 90_000
  await source.read(signal)
  assert.equal(count, 1)
  assert.equal(source.next(1), start + 180_000)
  assert.equal(source.next(5), start + 300_000)
})

test('different budgets and rate limits distinguish missing, zero and unlimited', () => {
  const data = parseTokenWorks({ key: {
    budget_windows: [
      { budget_duration: '45m', current_spend: 0, max_budget: 10 },
      { budget_duration: '2H', current_spend: 0, max_budget: 0 },
      { budget_duration: '3.5h', current_spend: 8 },
      { budget_duration: '1mo', max_budget: 100 }
    ],
    rate_limits: { rpm_limit: null, tpm_limit: '500', max_parallel_requests: null, unknown_fields: ['max_parallel_requests'] }
  } }, start)
  assert.deepEqual(data.meters.map(m => m.label), ['45m', '2h', '3.5h', '1mo'])
  assert.deepEqual(data.meters.map(m => m.percent), [0, null, null, null])
  assert.deepEqual(data.meters.map(m => m.remaining), [10, 0, null, null])
  assert.equal(data.tpm, 500)
  assert.deepEqual(data.unlimited, ['rpm'])
  assert.equal(data.updatedAt, null)
})

test('a rollover inside the cache waits only for the cache floor, even with a long interval', async () => {
  let now = start
  let count = 0
  const sync = campusSync(async () => ++count === 1
    ? sample('30m', start + 20_000) : sample('30m', start + 100_000), undefined, () => now)
  await sync.read(signal)
  assert.equal(sync.next(10), start + 20_000)
  now += 20_000
  assert.equal((await sync.read(signal)).meters[0].remaining, null)
  assert.equal(count, 1)
  assert.equal(sync.next(10), start + 60_000)
  now += 40_000
  assert.equal((await sync.read(signal)).meters[0].remaining, 70)
  assert.equal(count, 2)
})

test('a session replaced during a fetch discards the entire response', async () => {
  let revision = 'a'
  const sync = campusSync(async () => {
    revision = 'b'
    return sample('6h')
  }, async () => revision, () => start)
  assert.deepEqual(await sync.read(signal), failure('authPending'))
})

test('renewal and transient sign-out never bypass a server cooldown or reuse another account', async () => {
  let now = start
  let grant: string | null = 'initial'
  let reads = 0
  const sync = campusSync(async () => ++reads === 1 ? sample('1h')
    : reads === 2 ? { ...failure('busy'), retryAfterMs: 150_000 }
    : sample('2h', now + 120_000), async () => grant, () => now)
  await sync.read(signal)
  now += 60_000
  assert.equal((await sync.read(signal)).cached, true)
  const due = now + 150_000
  grant = null
  assert.deepEqual(await sync.read(signal), failure('authPending'))
  grant = 'renewed'
  now += 60_000
  assert.deepEqual(await sync.read(signal), { ...failure('busy'), retryAt: due })
  assert.equal(sync.next(10), due)
  now = due - 1
  await sync.read(signal)
  assert.equal(reads, 2)
  now++
  assert.equal((await sync.read(signal)).meters[0].label, '2h')
  assert.equal(reads, 3)
})

test('an explicit upgrade requirement differs from unknown errors and access denials', async () => {
  for (const [status, issue] of [[401, 'login'], [403, 'forbidden'], [404, 'unavailable'], [426, 'incompatible']] as const) {
    assert.deepEqual(await readUsage(new Response('private', { status })), failure(issue))
  }
})

test('startup, local access failures and expired grants recover on a new revision without a login loop', async () => {
  let now = start
  let scope: string | null = null
  let attempts = 0
  const sync = campusSync(async () => {
    attempts++
    return scope === 'old' ? failure('authExpired') : sample('2h', now + 120_000)
  }, async () => {
    if (scope === 'locked') throw new Error('private diagnostic')
    return scope
  }, () => now)
  assert.deepEqual(await sync.read(signal), failure('authPending'))
  assert.equal(sync.next(10), now + 30_000)
  scope = 'locked'
  assert.deepEqual(await sync.read(signal), failure('authRead'))
  assert.equal(attempts, 0)
  scope = 'old'
  assert.deepEqual(await sync.read(signal), failure('authExpired'))
  now += 30_000
  assert.deepEqual(await sync.read(signal), failure('authExpired'))
  assert.equal(attempts, 1)
  scope = 'renewed'
  const current = await sync.read(signal)
  assert.equal(current.meters[0].remaining, 70)
  assert.equal(attempts, 2)
  scope = null
  assert.deepEqual(await sync.read(signal), failure('authPending'))
})

test('HTTP denial and an expired authorization discard cached amounts instead of suggesting a network retry', async () => {
  assert.deepEqual(await readUsage(new Response('denied', { status: 403 })), failure('forbidden'))
  for (const issue of ['authRead', 'authExpired', 'authPending', 'forbidden'] as const) {
    let now = start
    let next = sample('3h')
    const sync = campusSync(async () => next, undefined, () => now)
    await sync.read(signal)
    now += 60_000
    next = failure(issue)
    assert.deepEqual(await sync.read(signal), next)
    next = failure('network')
    assert.deepEqual((await sync.read(signal)).meters, [])
  }
})

test('an explicit empty or unlimited snapshot replaces old tiers and rates, even across a later outage', async () => {
  for (const windows of [[], [{ limit_status: 'unlimited' }]]) {
    let now = start
    const replies = [
      { ...sample('3h'), rpm: 15 },
      parseTokenWorks({ status: 'ok', data_updated_at: start + 30_000, key: {
        budget_windows: windows, rate_limits: { rpm_limit: 5 }
      } }, start + 60_000),
      failure('busy')
    ]
    const source = campusSync(async () => replies.shift()!, undefined, () => now)
    await source.read(signal)
    now += 60_000
    const empty = await source.read(signal)
    assert.deepEqual(empty.meters, [])
    assert.equal(empty.cached, undefined)
    assert.equal(empty.updatedAt, start + 30_000)
    assert.equal(empty.rpm, 5)
    assert.equal(source.next(1), now + 60_000)
    now += 60_000
    const offline = await source.read(signal)
    assert.deepEqual(offline.meters, [])
    assert.equal(offline.rpm, undefined)
    assert.equal(offline.retryAt, now + 5000)
  }
})

test('a failed lookup can reuse a labeled reading until a disabled key invalidates it', async () => {
  let now = start
  const replies = [
    sample('6h'),
    parseTokenWorks({ status: 'unavailable', key: { budget_windows: [] } }, start),
    parseTokenWorks({ status: 'unavailable', key: { status: 'revoked' } }, start),
    failure('network')
  ]
  const source = campusSync(async () => replies.shift()!, undefined, () => now)
  await source.read(signal)
  now += 60_000
  assert.equal((await source.read(signal)).cached, true)
  now += 5000
  assert.deepEqual(await source.read(signal), failure('blocked'))
  assert.deepEqual((await source.read(signal)).meters, [])
})

test('older snapshots cannot restore removed windows or rate limits, even after a failed retry', async () => {
  let now = start
  const empty = parseTokenWorks({ data_updated_at: start, key: { budget_windows: [] } }, start)
  const old: Reading = { ...sample('6h', start + 600_000), rpm: 10, unlimited: ['parallel'] }
  const replies = [empty, { ...old, retryAfterMs: 90_000 }, failure('busy'), old,
    { ...sample('2h', start + 600_000), updatedAt: start + 60_000 }]
  const source = campusSync(async () => replies.shift()!, undefined, () => now)
  await source.read(signal)
  now += 60_000
  const rejected = await source.read(signal)
  assert.equal(rejected.issue, 'olderSnapshot')
  assert.deepEqual(rejected.meters, [])
  assert.equal(rejected.rpm, undefined)
  assert.equal(rejected.unlimited, undefined)
  assert.equal(rejected.updatedAt, old.updatedAt)
  assert.equal(rejected.validAt, undefined)
  assert.equal(source.next(10), now + 90_000)
  now += 89_999
  assert.deepEqual(await source.read(signal), rejected)
  now++
  assert.deepEqual((await source.read(signal)).meters, [])
  now += 5000
  assert.deepEqual((await source.read(signal)).meters, [])
  now += 60_000
  assert.equal((await source.read(signal)).meters[0].label, '2h')
})

test('comparison uses only dated snapshots of the same grant and never pins the clock to a future date', async () => {
  let now = start
  let scope = 'first'
  const read = (updatedAt: number | null) => ({ ...sample('2h', start + 900_000), updatedAt })
  const replies = [read(null), read(start + 900_000), read(start), read(start),
    { ...read(start - 1), issue: 'syncing' as const }, failure('network'), failure('blocked'), read(start - 1)]
  const source = campusSync(async () => replies.shift()!, async () => scope, () => now)
  for (let i = 0; i < 4; i++) {
    assert.equal((await source.read(signal)).meters[0].remaining, 70)
    now += 60_000
  }
  assert.deepEqual((await source.read(signal)).meters, [])
  now += 60_000
  assert.deepEqual((await source.read(signal)).meters, [])
  now += 5000
  assert.deepEqual(await source.read(signal), failure('blocked'))
  scope = 'second'
  assert.equal((await source.read(signal)).meters[0].remaining, 70)
})
