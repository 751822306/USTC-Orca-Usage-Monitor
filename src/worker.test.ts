import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { attach, showUsage } from './worker.ts'
import { parseQoder, parseTokenWorks } from './parse.ts'
import type { Reading } from './protocol.ts'

function harness(tw: () => Promise<Reading>, qoder: () => Promise<Reading>) {
  let dispose: () => void
  let opened = 0
  const host = mockHost({ capabilities: [], results: { 'statusBar.update': { ok: true } } })
  const module = {
    default(orca: OrcaWorkerApi) {
      dispose = attach(orca, { tokenworks: tw, qoder, open: async () => { opened++; return undefined } })
    },
    deactivate() { dispose() }
  }
  return { module, host, opens: () => opened }
}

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
