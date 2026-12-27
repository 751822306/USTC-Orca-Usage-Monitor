import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel.tsx'
import { example, demos } from './panel.check.ts'
import { statusItem } from './display.ts'
import { parseQoder } from './parse.ts'
import { failure, type Snapshot } from './protocol.ts'

test('both account views use server values and independent progress bars', async () => {
  const host = mockHost({ requests: { 'usage.get': example() } })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: '词元计划' }))
  assert.ok(view.find({ text: 'Qoder CN' }))
  assert.ok(view.find({ text: '15 / 60' }))
  assert.ok(view.find({ text: '剩余 800' }))
  assert.ok(view.find({ text: '套餐已用完，组织资源包剩余 800' }))
  assert.equal(view.find({ text: '账号可用额度已耗尽' }), null)
  const bars = view.findAll({ type: 'Progress' })
  assert.deepEqual(bars.map(b => b.props.value), [25, 40, 100, 80])
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('a cached snapshot is dated separately from local checks and release information', async () => {
  const state = example()
  const stamp = Date.UTC(2026, 0, 1)
  state.tokenworks = {
    ...state.tokenworks!, issue: 'busy', cached: true, validAt: stamp + 60_000, updatedAt: stamp,
    retryAt: stamp + 123_000, unlimited: ['rpm'], tpm: 400, parallel: null
  }
  state.versions = { installed: '1.0.0', latest: '1.0.1' }
  const view = await mount(panel, { host: mockHost({ requests: { 'usage.get': state } }) })
  assert.ok(view.find({ text: /上次有效查询 2026-01-01 08:01/ }))
  assert.ok(view.find({ text: /平台快照 2026-01-01 08:00/ }))
  assert.ok(view.find({ text: /下次尝试 01-01 08:02:03/ }))
  assert.ok(view.find({ text: /RPM 不限 · TPM 400 · 并发 —/ }))
  assert.ok(view.find({ text: /词元工坊 1.0.0/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('manual refresh, interval changes, and background updates reach the panel', async () => {
  let state = example()
  const host = mockHost({ requests: {
    'usage.get': () => state,
    'usage.refresh': () => {
      state = { ...state, tokenworks: failure('login') }
      return state
    },
    'usage.interval': ({ minutes }) => {
      assert.equal(minutes, 5)
      state = { ...state, interval: 5 }
      return state
    }
  } })
  const view = await mount(panel, { host })
  await view.press({ text: '刷新' })
  assert.ok(view.find({ text: /请打开词元工坊/ }))
  assert.ok(view.find({ text: '剩余 800' }))
  await view.select({ label: '自动刷新' }, '5')
  assert.equal(view.valueOf({ label: '自动刷新' }), '5')
  await view.post('usage.changed', { ...example(), qoder: failure('login') })
  assert.ok(view.find({ text: /qoder-cn 中执行/ }))
  assert.equal(view.find({ text: /请打开词元工坊/ }), null)
  assert.equal(view.find({ text: '剩余 800' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('unknown spend has no fake progress, and a failed panel connection can recover', async () => {
  const state: Snapshot = { ...example(), qoder: failure('missing') }
  state.tokenworks!.meters[0] = {
    ...state.tokenworks!.meters[0], used: null, percent: null, remaining: null
  }
  state.tokenworks!.issue = 'syncing'
  const host = mockHost({ requests: {
    'usage.get': () => { throw new Error('private diagnostic') },
    'usage.refresh': () => state
  } })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: /无法连接插件/ }))
  assert.equal(view.find({ text: /private diagnostic/ }), null)
  await view.press({ text: '刷新' })
  assert.ok(view.find({ text: /未找到 Qoder CN CLI/ }))
  assert.ok(view.find({ text: /平台快照待更新/ }))
  assert.equal(view.findAll({ type: 'Progress' }).length, 1)
  assert.equal(view.find({ text: /无法连接插件/ }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('a lost worker connection hides old balances and advice until refresh recovers', async () => {
  let attempts = 0
  const host = mockHost({ requests: {
    'usage.get': demos.exhausted,
    'usage.refresh': () => {
      if (++attempts === 1) throw new Error('private diagnostic')
      return example()
    }
  } })
  const view = await mount(panel, { host })
  try {
    assert.ok(view.find({ text: /后复查/ }))
    assert.ok(view.find({ text: /加购包剩余 12/ }))
    await view.press({ text: '刷新' })
    assert.ok(view.find({ text: /无法连接插件/ }))
    assert.equal(view.find({ text: /后复查|剩余|private diagnostic/ }), null)
    assert.equal(view.findAll({ type: 'Progress' }).length, 0)
    assert.equal(view.find({ label: '自动刷新' })?.props.disabled, true)
    await view.press({ text: '刷新' })
    assert.equal(view.find({ text: /无法连接插件|后复查/ }), null)
    assert.ok(view.find({ text: /组织资源包剩余 800/ }))
    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])
  } finally {
    await view.unmount()
  }
})

async function checkLateReply(failed: boolean) {
  let release!: () => void
  const delayed = new Promise<void>(resolve => { release = resolve })
  let started!: () => void
  const requested = new Promise<void>(resolve => { started = resolve })
  const host = mockHost({ requests: {
    'usage.get': example(),
    'usage.refresh': async () => {
      started()
      await delayed
      if (failed) throw new Error('late failure')
      return example()
    }
  } })
  const view = await mount(panel, { host })
  try {
    const refresh = view.press({ text: '刷新' })
    await requested
    const changed = view.post('usage.changed', demos.unavailable)
    release()
    await Promise.all([changed, refresh])
    assert.ok(view.find({ text: /请打开词元工坊/ }))
    assert.equal(view.find({ text: /剩余 800|无法连接插件|late failure/ }), null)
    assert.deepEqual(view.errors, [])
  } finally {
    await view.unmount()
  }
}

test('a late reply cannot restore balances after a login change at the same check time', () => checkLateReply(false))
test('a late failure cannot hide a completed background update', () => checkLateReply(true))

test('synthetic scenarios render without host refusals or warnings', async () => {
  for (const [name, data] of Object.entries(demos)) {
    const view = await mount(panel, { host: mockHost({ requests: { 'usage.get': data } }) })
    try {
      assert.deepEqual(view.errors, [])
      assert.deepEqual(view.warnings, [])
      assert.deepEqual(view.refusals, [])
      if (name === 'personal') assert.ok(view.find({ text: /可更新/ }))
      if (name === 'partial') assert.ok(view.find({ text: '余额待更新' }))
      if (name === 'schoolOffline') assert.ok(view.find({ text: '剩余 800' }))
      if (name === 'rollover') {
        assert.ok(view.find({ text: '刷新中' }))
        assert.ok(view.find({ text: '余额待更新' }))
        assert.ok(view.find({ text: '套餐已用完，加购包剩余 15' }))
        assert.equal(view.find({ text: /后复查|剩余 60/ }), null)
        assert.ok(view.find({ type: 'Progress', label: '组织资源包已用比例 · 不可用' }))
      }
    } finally {
      await view.unmount()
    }
  }
})

test('a disabled package cannot be presented as spendable credit', async () => {
  const state = example()
  state.qoder!.meters[1].available = false
  const view = await mount(panel, { host: mockHost({ requests: { 'usage.get': state } }) })
  assert.equal(view.find({ text: '剩余 800' }), null)
  assert.equal(view.find({ text: /套餐已用完/ }), null)
  assert.ok(view.find({ text: /组织资源包 · 不可用/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('empty school windows and unconfirmed organization availability are explicit, including progress labels', async () => {
  const state = demos.emptyWindows
  const view = await mount(panel, { host: mockHost({ requests: { 'usage.get': state } }) })
  try {
    assert.ok(view.find({ text: /未提供预算窗口/ }))
    assert.ok(view.find({ text: /RPM 5/ }))
    assert.equal(view.find({ text: /套餐已用完|账号可用额度已耗尽/ }), null)
    assert.ok(view.find({ text: '组织资源包 · 可用性未知' }))
    assert.deepEqual(view.findAll({ type: 'Progress' }).map(bar => bar.props.label),
      ['套餐已用比例', '组织资源包已用比例 · 可用性未知'])
    const status = statusItem(state)
    assert.match(status.text, /词元 未提供.*Qoder 套餐 100%$/)
    assert.match(status.tooltip, /组织资源包 · 可用性未知/)
  } finally {
    await view.unmount()
  }
})

test('two exhausted windows show the last reset as a recheck, without hiding earlier resets or available add-ons', async () => {
  const state = demos.exhausted
  const view = await mount(panel, { host: mockHost({ requests: { 'usage.get': state } }) })
  try {
    assert.ok(view.find({ text: '2 档已用尽，17:15 后复查' }))
    assert.ok(view.find({ text: '重置 06-12 11:15' }))
    assert.ok(view.find({ text: '重置 06-12 17:15' }))
    assert.ok(view.find({ text: /比本机查询早 9 分钟/ }))
    assert.ok(view.find({ text: '套餐已用完，加购包剩余 12' }))
    assert.ok(view.find({ text: '组织资源包 · 共享' }))
    const item = statusItem(state)
    assert.equal(item.text, '词元 2档用尽 | Qoder 套餐 100% · 加购 20%')
    assert.match(item.tooltip, /17:15 后复查/)
    assert.equal(item.tone, 'danger')
    await view.post('usage.changed', demos.missingReset)
    assert.ok(view.find({ text: '2 档已用尽，重置时间不全' }))
    assert.equal(view.find({ text: /后复查/ }), null)
    assert.equal(view.find({ text: /比本机查询早/ }), null)
    assert.match(statusItem(demos.missingReset).text, /套餐余 0 · 加购余 12$/)
    assert.match(statusItem(demos.missingReset).tooltip, /加购包 剩余 12/)
    assert.deepEqual(view.warnings, [])
    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.refusals, [])
  } finally {
    await view.unmount()
  }
})

test('cached readings do not predict recovery and backoff still allows refreshing Qoder', async () => {
  const state = { ...demos.exhausted, tokenworks: {
    ...demos.exhausted.tokenworks, issue: 'busy' as const, cached: true,
    retryAt: demos.exhausted.checkedAt! + 60_000
  } }
  let presses = 0
  const host = mockHost({ requests: {
    'usage.get': state,
    'usage.interval': ({ minutes }) => {
      assert.equal(minutes, 5)
      return { ...state, interval: 5 }
    },
    'usage.refresh': () => {
      presses++
      return { ...state, qoder: parseQoder({ isQuotaExceeded: true }) }
    }
  } })
  const view = await mount(panel, { host })
  try {
    assert.ok(view.find({ text: /等待期间仍可刷新 Qoder/ }))
    assert.ok(view.find({ text: /下次尝试 06-12 10:16:00/ }))
    assert.equal(view.find({ text: /后复查/ }), null)
    assert.ok(!statusItem(state).tooltip.includes('后复查'))
    await view.press({ text: '刷新' })
    assert.equal(presses, 1)
    assert.ok(view.find({ text: '账号可用额度已耗尽' }))
    await view.select({ label: '自动刷新' }, '5')
    assert.equal(view.valueOf({ label: '自动刷新' }), '5')
    assert.ok(view.find({ text: /等待期间仍可刷新 Qoder/ }))
    assert.deepEqual(view.errors, [])
  } finally {
    await view.unmount()
  }
})
