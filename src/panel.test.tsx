import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel.tsx'
import { example, demos } from './panel.check.ts'
import { statusItem } from './display.ts'
import { parseQoder } from './parse.ts'
import { failure, type LaunchResult, type Snapshot } from './protocol.ts'

test('desktop presses and explicit website links are independent of refresh, login and each other', async () => {
  const launches: string[] = []
  const host = mockHost({ requests: {
    'usage.get': demos.expiredSession,
    'usage.refresh': example(),
    'usage.launch': client => {
      launches.push(client)
      return client === 'tokenworks' ? 'started' : 'unverified'
    }
  } })
  const view = await mount(panel, { host })
  try {
    assert.ok(view.find({ text: '授权过期' }))
    assert.ok(view.find({ text: /左下角账户.*自动复查/ }))
    assert.equal(view.find({ text: /请打开词元工坊|需要登录/ }), null)
    assert.deepEqual(launches, [])
    await view.press({ text: '打开词元工坊' })
    assert.ok(view.find({ text: /已发送启动请求/ }))
    await view.press({ text: '打开 Qoder CN' })
    assert.ok(view.find({ text: /无法确认客户端版本或签名/ }))
    assert.ok(view.find({ text: '剩余 800' }))
    assert.deepEqual(host.callsOf('shell.openExternal'), [])
    await view.press({ text: '刷新' })
    assert.equal(view.find({ text: '授权过期' }), null)
    assert.ok(view.find({ text: '15 / 60' }))
    assert.deepEqual(launches, ['tokenworks', 'qoder-cn'])
    const links = view.findAll({ type: 'Link' })
    assert.deepEqual(links.map(link => link.props.href), ['https://tokenworks.ustc.edu.cn/', 'https://qoder.cn/'])
    assert.deepEqual(links.map(link => link.text), ['打开词元工坊网页', '打开 Qoder CN 网页'])
    assert.deepEqual(view.refusals, [])
    assert.deepEqual(view.errors, [])
  } finally {
    await view.unmount()
  }
})

test('even a disconnected panel keeps both desktop buttons and manual website choices', async () => {
  const states: LaunchResult[] = ['missing', 'failed', 'unsupported', 'busy']
  const host = mockHost({ requests: {
    'usage.get': () => { throw new Error('private detail') },
    'usage.launch': () => {
      if (!states.length) throw new Error('private detail')
      return states.shift()!
    }
  } })
  const view = await mount(panel, { host })
  try {
    assert.ok(view.find({ text: /无法连接插件/ }))
    assert.ok(view.find({ text: '打开词元工坊' }))
    for (const text of [/未找到桌面客户端/, /启动失败/, /此环境不支持/, /刚刚已请求打开/, /无法联系插件/]) {
      await view.press({ text: '打开 Qoder CN' })
      assert.ok(view.find({ text }))
      assert.equal(view.findAll({ type: 'Link' }).length, 2)
      assert.equal(view.find({ text: /private detail|已发送启动请求/ }), null)
    }
    assert.deepEqual(host.callsOf('shell.openExternal'), [])
    assert.deepEqual(view.errors, [])
  } finally {
    await view.unmount()
  }
})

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

test('a newer announcement does not establish Windows rollout or change the grant state', async () => {
  const state = demos.updateAvailable
  const view = await mount(panel, { host: mockHost({ requests: { 'usage.get': state } }) })
  try {
    assert.equal(view.find({ text: /可更新|已推送至本机/ }), null)
    assert.equal(view.find({ type: 'Link', text: '校方公告' })?.props.href, 'https://tokenworks.ustc.edu.cn/releases/')
    assert.ok(view.find({ text: /公告版本较新.*词元工坊内检查更新.*Windows/ }))
    for (const versions of [
      { installed: null, latest: '0.3.10' }, { installed: '0.3.4', latest: null },
      { installed: '0.3.10', latest: '0.3.10' }, { installed: '0.3.11', latest: '0.3.10' }
    ]) {
      await view.post('usage.changed', { ...state, versions })
      assert.equal(view.find({ text: /可更新|公告版本较新|检查更新/ }), null)
      assert.ok(view.find({ text: '授权过期' }))
      if (!versions.installed) assert.ok(view.find({ text: /未识别/ }))
      if (!versions.latest) assert.ok(view.find({ text: /待核验/ }))
    }
    assert.deepEqual(view.host.callsOf('shell.openExternal'), [])
    assert.deepEqual(view.errors, [])
  } finally {
    await view.unmount()
  }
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
  assert.ok(view.find({ text: /学校拒绝了当前授权/ }))
  assert.ok(view.find({ text: '剩余 800' }))
  await view.select({ label: '自动刷新' }, '5')
  assert.equal(view.valueOf({ label: '自动刷新' }), '5')
  await view.post('usage.changed', { ...example(), qoder: failure('login') })
  assert.ok(view.find({ text: /qoder-cn 中执行/ }))
  assert.equal(view.find({ text: /学校拒绝了当前授权/ }), null)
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
    assert.ok(view.find({ text: /学校拒绝了当前授权/ }))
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
      for (const text of ['打开词元工坊', '打开 Qoder CN']) {
        assert.equal(view.find({ type: 'Button', text })?.disabled, false)
      }
      assert.equal(view.findAll({ type: 'Link', text: /网页/ }).length, 2)
      assert.ok(view.find({ text: /^插件 v0\.3\.0 · 构建 [0-9a-f]{12}$/ }))
      if (name === 'updateAvailable') {
        assert.ok(view.find({ text: /在词元工坊内检查更新/ }))
        assert.ok(view.find({ text: /本地访问授权已过期/ }))
      }
      if (name === 'expiredSession' || name === 'upgradeRequired') assert.equal(view.find({ text: /检查更新/ }), null)
      if (name === 'upgradeRequired') assert.ok(view.find({ text: /426/ }))
      assert.ok(!JSON.stringify(view.host.calls).includes('usage.launch'))
      if (name === 'personal') assert.ok(view.find({ text: /公告版本较新/ }))
      if (name === 'partial') assert.ok(view.find({ text: '余额待更新' }))
      if (name === 'olderSnapshot') {
        assert.ok(view.find({ text: /更早的快照/ }))
        assert.ok(view.find({ text: '下次尝试 06-12 10:16:00' }))
        assert.equal(view.find({ text: /RPM|后复查|剩余|未提供预算窗口/ }), null)
        assert.match(statusItem(data).text, /词元 同步中.*Qoder 已耗尽/)
      }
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

test('account exhaustion suppresses spendable balances without erasing package usage or affecting campus', async () => {
  const state = { ...example(), qoder: demos.olderSnapshot.qoder }
  const view = await mount(panel, { host: mockHost({ requests: { 'usage.get': state } }) })
  try {
    assert.ok(view.find({ text: '账号可用额度已耗尽' }))
    assert.ok(view.find({ text: '5 / 20' }))
    assert.ok(view.find({ text: '剩余 45' }))
    assert.equal(view.find({ text: /^剩余 (1|2|3|15)$/ }), null)
    assert.ok(view.find({ type: 'Progress', label: /组织资源包已用比例.*账号额度已耗尽/ }))
    const item = statusItem(state)
    assert.match(item.text, /Qoder 已耗尽/)
    assert.ok(!item.tooltip.includes('剩余'))
    assert.match(item.tooltip, /组织资源包.*账号额度已耗尽/)
    await view.post('usage.changed', example())
    assert.ok(view.find({ text: '剩余 800' }))
    assert.equal(view.find({ text: /账号额度已耗尽/ }), null)
  } finally {
    await view.unmount()
  }
})

test('an invalid expiry suppresses only the affected balance, including after a live change and recovery', async () => {
  const state = demos.uncertainExpiry
  const view = await mount(panel, { host: mockHost({ requests: { 'usage.get': state } }) })
  try {
    assert.ok(view.find({ text: '套餐已用完，加购包剩余 12' }))
    assert.ok(view.find({ text: '组织资源包 · 有效期待核验' }))
    assert.ok(view.find({ type: 'Progress', label: '组织资源包已用比例 · 有效期待核验' }))
    assert.equal(view.find({ text: /剩余 95|组织资源包 · 共享/ }), null)
    assert.match(statusItem(state).text, /Qoder 套餐 100% · 加购 20%$/)
    await view.post('usage.changed', { ...state, qoder: parseQoder({
      expiresAt: state.checkedAt! + 60_000, userQuota: { used: 4, total: 4, expiresAt: 'invalid' },
      addOnQuota: { remaining: 12 }
    }, state.checkedAt!) })
    assert.ok(view.find({ text: '套餐 · 有效期待核验' }))
    assert.equal(view.find({ text: /套餐到期|套餐已用完/ }), null)
    assert.ok(view.find({ text: '剩余 12' }))
    await view.post('usage.changed', example())
    assert.equal(view.find({ text: /有效期待核验/ }), null)
    assert.ok(view.find({ text: '套餐已用完，组织资源包剩余 800' }))
    assert.deepEqual(view.errors, [])
  } finally {
    await view.unmount()
  }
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
