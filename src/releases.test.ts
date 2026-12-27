import { assert, test } from 'orca/testing'
import { mock } from 'node:test'
import { readProductVersion, readReleaseIndex, watchVersions } from './releases.ts'
import { newerRelease } from './display.ts'

function entry(version: string) {
  return '<li><a href="' + version + '.html">词元工坊 ' + version + '</a><span>2025-01-01</span></li>'
}

const uninstall = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
const id = [8, 4, 4, 4, 12].map(n => '0'.repeat(n)).join('-')
const product = uninstall.replace('HKCU', 'HKEY_CURRENT_USER') + '\\{' + id + '}'

test('only the exact TokenWorks uninstall match and its DisplayVersion are queried', async () => {
  const calls: string[][] = []
  const version = await readProductVersion(async args => {
    calls.push(args)
    return calls.length === 1 ? '\r\n' + product + '\r\n' : '    DisplayVersion    REG_SZ    1.2.30\r\n'
  })
  assert.equal(version, '1.2.30')
  assert.deepEqual(calls, [
    ['query', uninstall, '/s', '/e', '/d', '/f', '词元工坊'],
    ['query', product, '/v', 'DisplayVersion']
  ])
})

test('unknown, nested and ambiguous keys stop before the second query', async () => {
  for (const found of ['', product + '\\Other', product.replace('CURRENT_USER', 'LOCAL_MACHINE'), product + '\n' + product]) {
    let calls = 0
    assert.equal(await readProductVersion(async () => { calls++; return found }), null)
    assert.equal(calls, 1)
  }
  assert.equal(await readProductVersion(async args => args.includes('/v') ? 'DisplayVersion REG_SZ 1.2.3-beta' : product), null)
  assert.equal(await readProductVersion(async () => { throw new Error('unavailable') }), null)
})

test('the public release index is read once without credentials or redirects', async () => {
  const calls: string[] = []
  const version = await readReleaseIndex(new AbortController().signal, async (url, init) => {
    calls.push(url)
    assert.equal(init.method, 'GET')
    assert.equal(init.credentials, 'omit')
    assert.equal(init.redirect, 'error')
    assert.equal(init.headers, undefined)
    assert.ok(init.signal)
    return new Response(entry('2.0.0-rc.1') + entry('1.2.10') + entry('1.2.9'))
  })
  assert.deepEqual(calls, ['https://tokenworks.ustc.edu.cn/releases/'])
  assert.equal(version, '1.2.10')
})

test('invalid, oversized, redirected, failed and cancelled responses have no version', async () => {
  const valid = entry('1.2.3')
  const signal = new AbortController().signal
  for (const page of [
    new Response('<a href="/other/1.2.3.html">other</a><a data-href="1.2.3.html">other</a>'),
    new Response(valid, { status: 302 }),
    new Response(valid, { status: 503 }),
    new Response(valid, { headers: { 'content-length': '131073' } }),
    new Response(valid + ' '.repeat(128 * 1024))
  ]) assert.equal(await readReleaseIndex(signal, async () => page), null)
  assert.equal(await readReleaseIndex(signal, async () => { throw new Error('offline') }), null)
  const aborted = await readReleaseIndex(AbortSignal.abort(), async (_, init) => {
    init.signal?.throwIfAborted()
    return new Response(valid)
  })
  assert.equal(aborted, null)
})

test('only dated, matching, canonical stable release entries can suggest an upgrade', async () => {
  const signal = new AbortController().signal
  for (const raw of ['01.0.0', '1.2.03', '1.1234567.0', '2.0.0-rc.1', '2.0.0+build', '1.0', '2.0.0.0']) {
    assert.equal(await readReleaseIndex(signal, async () => new Response(entry(raw))), null)
    assert.equal(newerRelease({ installed: '0.1.1', latest: raw }), false)
    assert.equal(newerRelease({ installed: raw, latest: '3.0.0' }), false)
  }
  const good = entry('1.0.3')
  for (const html of [good.replace('1.0.3.html', '9.9.9.html'), good.replace('2025', '2999'),
    good.replace('01-01', '02-30'), '<!--' + good + '-->', '<script>' + good + '</script>']) {
    assert.equal(await readReleaseIndex(signal, async () => new Response(html)), null)
  }
  assert.equal(newerRelease({ installed: '1.2.9', latest: '1.2.10' }), true)
  assert.equal(newerRelease({ installed: '1.3.0', latest: '1.2.10' }), false)
})

test('hourly install detection shares a daily index, clears stale advice on failure and stops on disposal', async () => {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 })
  const controller = new AbortController()
  let reads = 0
  let local = '1.0.0'
  let last = ''
  const tick = async (hours: number) => {
    mock.timers.tick(hours * 3_600_000)
    await new Promise<void>(resolve => setImmediate(resolve))
  }
  try {
    watchVersions(controller.signal, async () => local, async () => {
      if (++reads === 2) throw new Error('offline')
      return '1.1.0'
    }, v => { last = v.installed + '/' + v.latest })
    await tick(0)
    assert.equal(last, '1.0.0/1.1.0')
    local = '1.1.0'
    await tick(1)
    assert.equal(last, '1.1.0/1.1.0')
    assert.equal(reads, 1)
    await tick(23)
    assert.equal(last, '1.1.0/null')
    await tick(1)
    assert.equal(last, '1.1.0/1.1.0')
    controller.abort()
    await tick(24)
    assert.equal(reads, 3)
  } finally {
    controller.abort()
    mock.timers.reset()
  }
})
