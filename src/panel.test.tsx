import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel.tsx'
import { example, demos } from './panel.check.ts'
import { statusItem } from './display.ts'
import { failure, type Snapshot } from './protocol.ts'

test('both account views use server values and independent progress bars', async () => {
  const host = mockHost({ requests: { 'usage.get': example() } })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: '词元计划' }))
  assert.ok(view.find({ text: 'Qoder CN' }))
  assert.ok(view.find({ text: '15 / 60' }))
  assert.ok(view.find({ text: '剩余 800' }))
  assert.ok(view.find({ text: '套餐已用完，资源包仍有余额' }))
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
  assert.equal(view.find({ text: /资源包仍有余额/ }), null)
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
    assert.equal(view.find({ text: /资源包仍有余额|账号可用额度已耗尽/ }), null)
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
