import { assert, test } from 'orca/testing'
import { readProductVersion, readReleaseIndex } from './releases.ts'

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
    return new Response('<a href="2.0.0-rc.1.html">rc</a><a href="1.2.10.html">stable</a><a href="1.2.9.html">old</a>')
  })
  assert.deepEqual(calls, ['https://tokenworks.ustc.edu.cn/releases/'])
  assert.equal(version, '1.2.10')
})

test('invalid, oversized, redirected, failed and cancelled responses have no version', async () => {
  const valid = '<a href="1.2.3.html">stable</a>'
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
