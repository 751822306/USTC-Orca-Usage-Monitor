import { mock } from 'node:test'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { attach, showUsage } from './worker.ts'
import { parseQoder, parseTokenWorks } from './parse.ts'
import { failure, type Reading } from './protocol.ts'

function harness(tw: () => Promise<Reading>, qoder: () => Promise<Reading>,
  options: Pick<Parameters<typeof attach>[1], 'revision' | 'versions'> = {}) {
  let dispose: () => void
  let opened = 0
  const host = mockHost({ capabilities: [], results: { 'statusBar.update': { ok: true } } })
  const module = {
    default(orca: OrcaWorkerApi) {
      dispose = attach(orca, { ...options, tokenworks: tw, qoder, launch: async () => 'unsupported',
        open: async () => { opened++; return undefined } })
    },
    deactivate() { dispose() }
  }
  return { module, host, opens: () => opened }
}

test('a local renewal after a denial wakes only campus and shares the poll while the version check stalls', async () => {
  let scope = 'old'
  let calls = 0
  let qoder = 0
  let release!: (data: Reading) => void
  const waiting = new Promise<Reading>(resolve => { release = resolve })
  const sample = harness(async () => ++calls === 1 ? failure('login') : waiting,
    async () => { qoder++; return failure('missing') }, {
      revision: async () => scope,
      versions: { local: async () => null, remote: async () => new Promise(() => {}) }
    })
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2026, 0, 1) })
  const worker = await mountWorker(sample.module, { host: sample.host })
  const tick = async () => {
    mock.timers.tick(30_000)
    await new Promise<void>(resolve => setImmediate(resolve))
  }
  try {
    const initial = await worker.request('usage.get')
    await worker.request('usage.interval', { minutes: 10 })
    await tick()
    assert.equal((await worker.request('usage.get')).checkedAt, initial.checkedAt)
    assert.equal(calls, 1)
    scope = 'renewed'
    await tick()
    assert.equal(calls, 2)
    assert.equal(qoder, 1)
    const manual = worker.request('usage.refresh')
    release(expiring(Date.now() + 90_000).tokenworks)
    assert.equal((await manual).tokenworks?.meters.length, 2)
    assert.equal(calls, 2)
    assert.equal(qoder, 1)
  } finally {
    release(failure('timeout'))
    await worker.deactivate()
    mock.timers.reset()
  }
})

test('a switch while Qoder is still loading invalidates even a completed campus request', async () => {
  let scope = 'a'
  let finish!: (data: Reading) => void
  const sample = harness(async () => expiring(Date.now() + 90_000).tokenworks,
    () => new Promise(resolve => { finish = resolve }), { revision: async () => scope })
  const worker = await mountWorker(sample.module, { host: sample.host })
  try {
    const result = worker.request('usage.get')
    await new Promise<void>(resolve => setImmediate(resolve))
    scope = 'b'
    finish(failure('missing'))
    assert.deepEqual((await result).tokenworks, failure('authPending'))
    assert.ok(!JSON.stringify(worker.posts).includes('remaining'))
  } finally { await worker.deactivate() }
})

function expiring(until: number) {
  const tokenworks = parseTokenWorks({ key: { budget_windows: [
    { budget_duration: '3h', max_budget: 20, current_spend: 20, reset_at: until },
    { budget_duration: '1d', max_budget: 100, current_spend: 10, reset_at: until + 60_000 }
  ] } }, until - 1)
  const qoder = parseQoder({
    userQuota: { total: 10, used: 10 },
    orgResourcePackage: { cap: 100, used: 40, available: true, expiresAt: until },
    addOnQuota: { total: 20, used: 5, expiresAt: until + 60_000 }
  }, until - 1)
  return { tokenworks, qoder }
}

async function checkRollover(manual: boolean) {
  const now = Date.UTC(2026, 0, 1)
  const until = now + 30_000
  const first = expiring(until)
  let reply!: (value: Reading) => void
  const waiting = new Promise<Reading>(resolve => { reply = resolve })
  let calls = 0
  const sample = harness(async () => first.tokenworks, async () => ++calls === 1 ? first.qoder : waiting)
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  const worker = await mountWorker(sample.module, { host: sample.host })
  try {
    const initial = await worker.request('usage.get')
    assert.equal(initial.tokenworks?.meters[0].remaining, 0)
    assert.equal(initial.qoder?.meters[2].available, true)
    const manualRequest = manual ? worker.request('usage.refresh') : undefined
    assert.equal(calls, manual ? 2 : 1)
    mock.timers.tick(30_000)
    const pending = await worker.request('usage.get')
    assert.equal(pending.refreshing, true)
    assert.equal(pending.checkedAt, initial.checkedAt)
    assert.equal(pending.tokenworks?.issue, 'syncing')
    assert.deepEqual(pending.tokenworks?.meters.map(m => m.remaining), [null, 90])
    assert.equal(pending.qoder?.meters[2].available, false)
    assert.deepEqual(worker.posts.at(-1), { event: 'usage.changed', payload: pending })
    assert.match(JSON.stringify(sample.host.callsOf('statusBar.update').at(-1)), /词元 同步中.*加购 25%/)
    const completed = manualRequest ?? worker.request('usage.refresh')
    reply(parseQoder({ userQuota: { total: 50, used: 10 } }))
    const latest = await completed
    assert.equal(latest.qoder?.meters.length, 1)
    assert.equal(latest.qoder?.meters[0].remaining, 40)
    assert.equal(calls, 2)
  } finally {
    reply(first.qoder)
    await worker.deactivate()
    mock.timers.reset()
  }
}

test('a reset updates the panel and status at the start of a scheduled poll', () => checkRollover(false))
test('a reset updates the panel and status during a slow manual refresh', () => checkRollover(true))

test('deadlines crossed between parsing and publication never reach the panel or status as current', async () => {
  const until = Date.now()
  const early = expiring(until)
  const sample = harness(async () => early.tokenworks, async () => early.qoder)
  const worker = await mountWorker(sample.module, { host: sample.host })
  try {
    const result = await worker.request('usage.get')
    assert.equal(result.qoder?.meters[2].available, false)
    assert.equal(result.tokenworks?.meters[0].until, null)
    assert.deepEqual(result.tokenworks?.meters.map(m => m.percent), [null, 10])
    assert.deepEqual(worker.posts.at(-1), { event: 'usage.changed', payload: result })
    const bar = JSON.stringify(sample.host.callsOf('statusBar.update'))
    assert.match(bar, /组织资源包 · 不可用/)
    assert.ok(!bar.includes('后复查'))
    assert.equal(early.qoder.meters[2].available, true)
    assert.equal(early.tokenworks.meters[0].used, 20)
  } finally {
    await worker.deactivate()
  }
})

test('only the usage panel can request a client and polling never launches either app', async () => {
  const calls: string[] = []
  let dispose: () => void
  const worker = await mountWorker({
    default(orca: OrcaWorkerApi) {
      dispose = attach(orca, {
        tokenworks: async () => ({ meters: [], issue: 'authExpired' }),
        qoder: async () => ({ meters: [], issue: 'missing' }),
        open: async () => undefined,
        launch: async client => { calls.push(client); return 'started' }
      })
    },
    deactivate() { dispose() }
  }, { host: mockHost({ results: { 'statusBar.update': { ok: true } } }) })
  try {
    await worker.request('usage.get')
    await worker.request('usage.interval', { minutes: 5 })
    await worker.request('usage.refresh')
    assert.equal(await worker.request('usage.launch', 'qoder-cn', { panel: 'other' }), 'unsupported')
    assert.deepEqual(calls, [])
    assert.equal(await worker.request('usage.launch', 'qoder-cn', { panel: 'usage' }), 'started')
    assert.deepEqual(calls, ['qoder-cn'])
    assert.equal((await worker.request('usage.get')).tokenworks?.issue, 'authExpired')
  } finally {
    await worker.deactivate()
  }
})

test('concurrent requests share a poll, send one result, and update the host without capabilities', async () => {
  let polls = 0
  const sample = harness(async () => {
    polls++
    return parseTokenWorks({ key: { budget_windows: [
      { budget_duration: '3h', max_budget: 30, current_spend: 3 }
    ] } })
  }, async () => parseQoder({ userQuota: { total: 1000, used: 800, remaining: 200 } }))
  const worker = await mountWorker(sample.module, { host: sample.host })
  try {
    const [a, b] = await Promise.all([worker.request('usage.get'), worker.request('usage.refresh')])
    assert.equal(polls, 1)
    assert.deepEqual(a, b)
    assert.equal(a.interval, 1)
    assert.equal(a.refreshing, false)
    assert.deepEqual(worker.posts.at(-1), { event: 'usage.changed', payload: a })
    const calls = sample.host.callsOf('statusBar.update')
    assert.equal(calls.length, 1)
    assert.match(JSON.stringify(calls[0]), /词元 3h 10% \| Qoder 80%/)
    assert.deepEqual(worker.refusals, [])
    assert.deepEqual(worker.logs, [])
    await worker.command('usage.open')
    assert.equal(sample.opens(), 1)
    await worker.request('usage.get')
    assert.equal(polls, 1)
    assert.equal((await worker.request('usage.interval', { minutes: 0 })).interval, 1)
    assert.equal((await worker.request('usage.interval', { minutes: 5 })).interval, 5)
    assert.deepEqual(sample.host.data().storage, {})
  } finally {
    await worker.deactivate()
  }
})

test('one failing source cannot hide a working source or expose raw errors to Orca', async () => {
  const sample = harness(async () => { throw new Error('sensitive details') },
    async () => parseQoder({ userQuota: { total: 10, remaining: 6, used: 4 } }))
  const worker = await mountWorker(sample.module, { host: sample.host })
  try {
    const state = await worker.request('usage.refresh')
    assert.equal(state.tokenworks?.issue, 'unavailable')
    assert.deepEqual(state.tokenworks?.meters, [])
    assert.ok(state.tokenworks?.retryAt)
    assert.equal(state.qoder?.meters[0].remaining, 6)
    assert.ok(!JSON.stringify([state, worker.logs, worker.posts, sample.host.calls]).includes('sensitive'))
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
  }
})

test('status bar opens the published panel and only falls back on plugin_not_found', async () => {
  for (const first of ['opened', 'absent', 'failed'] as const) {
    const calls: string[][] = []
    const result = await showUsage(async args => {
      calls.push(args)
      return calls.length === 1 ? first : 'opened'
    })
    assert.equal(Boolean(result), first === 'failed')
    const expected = ['plugin', 'open', '751822306.cn-usage-monitor', '--panel', 'usage', '--environment', 'local', '--json']
    assert.deepEqual(calls[0], expected)
    assert.equal(calls.length, first === 'absent' ? 2 : 1)
    if (first === 'absent') assert.deepEqual(calls[1], ['plugin', 'open', 'local.cn-usage-monitor', ...expected.slice(3)])
  }
})
