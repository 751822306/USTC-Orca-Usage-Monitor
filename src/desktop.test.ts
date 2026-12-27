import { execFile } from 'node:child_process'
import { win32 } from 'node:path'
import { promisify } from 'node:util'
import { assert, test } from 'orca/testing'
import { clientChecks, desktopHandler } from './desktop.ts'
import type { DesktopClient, LaunchResult } from './protocol.ts'

const caller = {
  panel: { id: 'test', surface: 'panel' as const, contributionId: 'usage' },
  signal: new AbortController().signal
}

test('desktop dispatch admits only the two literal clients from an active usage panel', async () => {
  const calls: DesktopClient[] = []
  const dispatch = desktopHandler(async client => { calls.push(client); return 'started' })
  for (const value of [undefined, null, '', 'qoder', 'Qoder CN', 'qoder-cn --update', 'tokenworks ',
    'file:///app', 'https://invalid.example/', 'cmd.exe', ['tokenworks'], { target: 'tokenworks' }]) {
    assert.equal(await dispatch(value as DesktopClient, caller), 'unsupported')
  }
  assert.equal(await dispatch('tokenworks', { ...caller, panel: { ...caller.panel, surface: 'editor' } }), 'unsupported')
  assert.equal(await dispatch('tokenworks', { ...caller, panel: { ...caller.panel, contributionId: 'other' } }), 'unsupported')
  assert.equal(await dispatch('tokenworks', { ...caller, signal: AbortSignal.abort() }), 'unsupported')
  assert.deepEqual(calls, [])
  assert.equal(await dispatch('tokenworks', caller), 'started')
  assert.equal(await dispatch('tokenworks', caller), 'busy')
  assert.equal(await dispatch('qoder-cn', caller), 'started')
  assert.deepEqual(calls, ['tokenworks', 'qoder-cn'])
})

test('a pending launch coalesces only its own client and a failed launch is retryable', async () => {
  let resolve!: (value: LaunchResult) => void
  let attempts = 0
  const dispatch = desktopHandler(async client => {
    if (client === 'qoder-cn') throw new Error('private detail')
    if (++attempts === 1) return new Promise<LaunchResult>(done => { resolve = done })
    return 'started'
  })
  const first = dispatch('tokenworks', caller)
  assert.equal(await dispatch('tokenworks', caller), 'busy')
  assert.equal(await dispatch('qoder-cn', caller), 'failed')
  resolve('missing')
  assert.equal(await first, 'missing')
  assert.equal(await dispatch('tokenworks', caller), 'started')
  assert.equal(attempts, 2)
})

// Only pure functions with synthetic records. No registry, signature lookup or app launch.
if (process.platform === 'win32') test('Windows resolves signed GUI identities, rejecting substitutions, invalid roots and versions', async () => {
  const system = win32.join(process.env.SystemRoot!, 'System32')
  const check = clientChecks + String.raw`
$ErrorActionPreference = 'Stop'
$tw = @{DisplayName='词元工坊'; DisplayVersion='1.2.3'; Publisher='中国科学技术大学'; InstallLocation='Z:\Apps\School'; DisplayIcon='Z:\Apps\School\词元工坊.exe,0'}
$cn = @{DisplayName='Qoder CN 3.2.1'; DisplayVersion='3.2.1'; Publisher='Qoder'; DisplayIcon='Z:\Apps\Qoder CN\uninstallerIcon.ico'}
$school = Resolve-Client 'tokenworks' $tw
$china = Resolve-Client 'qoder-cn' $cn
if ($school.path -cne 'Z:\Apps\School\词元工坊.exe' -or $china.path -cne 'Z:\Apps\Qoder CN\.qoder-versions\3.2.1\Qoder CN.exe') { exit 1 }
foreach ($target in $school,$china) {
  $v = @{ProductName=$target.name; FileDescription=$target.name; InternalName=$target.name; CompanyName=$target.company; ProductVersion=$target.version+'.0'}
  if (!(Test-ClientIdentity $target $v Valid $target.signer)) { exit 2 }
  if ((Test-ClientIdentity $target $v NotSigned $target.signer) -or (Test-ClientIdentity $target $v Valid 'other')) { exit 3 }
  foreach ($wrong in 'Qoder','qoderclicn','dsh','Updater','Uninstall Qoder CN') {
    $v.ProductName = $wrong
    if (Test-ClientIdentity $target $v Valid $target.signer) { exit 4 }
  }
  $v.ProductName = $target.name
  $v.ProductVersion = '0.0.1'
  if (Test-ClientIdentity $target $v Valid $target.signer) { exit 5 }
}
foreach ($root in 'relative','\\remote\share','Z:\Apps\..\Other','Z:\Apps.','Z:\Apps:other','Z:\Bad\.\Sub') {
  $cn.DisplayIcon = "$root\uninstallerIcon.ico"
  if (Resolve-Client 'qoder-cn' $cn) { exit 6 }
}
$tw.DisplayIcon = 'Z:\Apps\School\dsh.exe,0'
if (Resolve-Client 'tokenworks' $tw) { exit 7 }
$cn.DisplayIcon = 'Z:\Apps\Qoder CN\uninstallerIcon.ico'
$cn.DisplayName = 'Qoder 3.2.1'
if (Resolve-Client 'qoder-cn' $cn) { exit 8 }
exit 0
`
  await promisify(execFile)(win32.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', check], { shell: false, windowsHide: true, cwd: system, timeout: 10_000 })
})
