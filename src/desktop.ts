import { spawn } from 'node:child_process'
import { win32 } from 'node:path'
import type { PanelRequestContext } from 'orca/worker'
import type { DesktopClient, LaunchResult } from './protocol.ts'

// Fixed Windows installer registrations. Neither a protocol handler nor a command
// from the registry is executed. The registry only locates the signed GUI.
export const clientChecks = String.raw`
function Resolve-Client($client, $record) {
  $version = $record.DisplayVersion
  if ($version -isnot [string] -or $version -cnotmatch '\A\d{1,6}\.\d{1,6}\.\d{1,6}\z') { return }
  if ($client -ceq 'tokenworks') {
    $name = '词元工坊'
    $company = $signer = '中国科学技术大学'
    $root = $record.InstallLocation
    if ($record.DisplayName -cne $name -or $record.DisplayIcon -cne "$root\$name.exe,0") { return }
    $exe = "$root\$name.exe"
  } elseif ($client -ceq 'qoder-cn') {
    $name = 'Qoder CN'
    $company = 'Qoder'
    $signer = 'Alibaba Cloud Computing Co., Ltd.'
    if ($record.DisplayName -cne "$name $version" -or $record.DisplayIcon -cnotmatch '\A(.+)\\uninstallerIcon\.ico\z') { return }
    $root = $Matches[1]
    $exe = "$root\.qoder-versions\$version\$name.exe"
  } else { return }
  if ($record.Publisher -cne $company -or $root -isnot [string] -or
      $root -cnotmatch '\A[A-Za-z]:\\[^\\]' -or $root.Substring(2) -match '[:/*?"<>|\x00-\x1f]' -or
      $root -match '[. ](?:\\|$)' -or [IO.Path]::GetFullPath($root) -cne $root) { return }
  return @{ path=$exe; name=$name; version=$version; company=$company; signer=$signer }
}

function Test-ClientIdentity($target, $info, $status, $signer) {
  return ($status -ceq 'Valid' -and $signer -ceq $target.signer -and
    $info.ProductName -ceq $target.name -and $info.InternalName -ceq $target.name -and
    $info.FileDescription -ceq $target.name -and $info.CompanyName -ceq $target.company -and
    $info.ProductVersion -cmatch ('\A' + [regex]::Escape($target.version) + '(\.\d+)?\z'))
}
`

// No interpolation, profile, user modules, inherited agent secrets or PATH search.
// Keep an exclusive-against-writes handle through verification and CreateProcess.
const windowsClient = clientChecks + String.raw`
$ErrorActionPreference = 'Stop'
$client = $env:USAGE_CLIENT
if ($client -ceq 'tokenworks') { $id = '47b63482-57dd-54bd-a60b-00f3c288efc1' }
elseif ($client -ceq 'qoder-cn') { $id = 'f160a86b-5726-553b-9fff-d78743c4373f' }
else { exit 12 }
try {
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey("Software\Microsoft\Windows\CurrentVersion\Uninstall\$id")
  if (!$key) { exit 11 }
  $record = @{}
  foreach ($field in 'DisplayName','DisplayVersion','Publisher','InstallLocation','DisplayIcon') {
    $value = $key.GetValue($field, $null, 'DoNotExpandEnvironmentNames')
    if ($null -ne $value -and $value -isnot [string]) { exit 12 }
    $record[$field] = $value
  }
  $key.Dispose()
  $target = Resolve-Client $client $record
  if (!$target) { exit 12 }
  $path = $target.path
  $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($path))
  if ($drive.DriveType -ne 'Fixed') { exit 12 }
  $dir = [IO.Path]::GetDirectoryName($path)
  $part = $drive.Name
  foreach ($segment in $path.Substring($part.Length).Split('\')) {
    $part = [IO.Path]::Combine($part, $segment)
    if ([IO.File]::GetAttributes($part) -band [IO.FileAttributes]::ReparsePoint) { exit 12 }
  }
  $lock = [IO.File]::Open($path, 'Open', 'Read', 'Read')
  $sig = Microsoft.PowerShell.Security\Get-AuthenticodeSignature -LiteralPath $path
  $signer = $sig.SignerCertificate.GetNameInfo('SimpleName', $false)
  $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($path)
  if (!(Test-ClientIdentity $target $info $sig.Status.ToString() $signer)) { exit 12 }
} catch [IO.FileNotFoundException] { exit 11 }
  catch [IO.DirectoryNotFoundException] { exit 11 }
  catch { exit 12 }
if ($env:USAGE_ACTION -cne 'launch') { exit 10 }
try {
  $start = [Diagnostics.ProcessStartInfo]::new()
  $start.FileName = $path
  $start.WorkingDirectory = $dir
  $start.UseShellExecute = $false
  $start.EnvironmentVariables.Remove('USAGE_ACTION')
  $start.EnvironmentVariables.Remove('USAGE_CLIENT')
  $child = [Diagnostics.Process]::Start($start)
  if (!$child) { exit 13 }
  $child.Dispose()
} catch { exit 13 }
finally { $lock.Dispose() }
exit 14
`

function runClient(client: DesktopClient, action: 'check' | 'launch', signal: AbortSignal): Promise<LaunchResult | 'verified'> {
  const root = process.env.SystemRoot
  if (process.platform !== 'win32' || !root || !/^[a-z]:\\Windows$/i.test(root)) return Promise.resolve('unsupported')
  if (signal.aborted || (client !== 'tokenworks' && client !== 'qoder-cn')) return Promise.resolve('failed')
  const system = win32.join(root, 'System32')
  const home = win32.join(system, 'WindowsPowerShell', 'v1.0')
  const env: NodeJS.ProcessEnv = {
    SystemRoot: root, WINDIR: root, PATH: [system, root, home].join(';'), PSModulePath: win32.join(home, 'Modules'),
    USAGE_CLIENT: client, USAGE_ACTION: action
  }
  for (const name of ['USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES',
    'HOMEDRIVE', 'HOMEPATH', 'TEMP', 'TMP', 'USERNAME', 'USERDOMAIN', 'COMPUTERNAME']) {
    if (process.env[name]) env[name] = process.env[name]
  }
  return new Promise(resolve => {
    const child = spawn(win32.join(home, 'powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', windowsClient],
      { cwd: system, env, shell: false, windowsHide: true, stdio: 'ignore', timeout: 12_000, signal })
    child.once('error', () => resolve('failed'))
    child.once('exit', code => resolve(code === 10 && action === 'check' ? 'verified'
      : code === 14 && action === 'launch' ? 'started'
      : code === 11 ? 'missing' : code === 12 ? 'unverified' : 'failed'))
  })
}

// Read-only diagnostic. No panel handler exposes it or accepts a path or command.
export function verifyDesktop(client: DesktopClient) {
  return runClient(client, 'check', new AbortController().signal)
}

export async function launchDesktop(client: DesktopClient, signal: AbortSignal): Promise<LaunchResult> {
  const result = await runClient(client, 'launch', signal)
  return result === 'verified' ? 'failed' : result
}

export function desktopHandler(launch: typeof launchDesktop) {
  const active = new Set<DesktopClient>()
  const lastStart = new Map<DesktopClient, number>()
  return async (client: DesktopClient, { panel, signal }: PanelRequestContext): Promise<LaunchResult> => {
    if (signal.aborted || panel.surface !== 'panel' || panel.contributionId !== 'usage' ||
        (client !== 'tokenworks' && client !== 'qoder-cn')) return 'unsupported'
    if (active.has(client) || performance.now() - (lastStart.get(client) ?? -Infinity) < 2000) return 'busy'
    active.add(client)
    try {
      const result = await launch(client, signal)
      if (result === 'started') lastStart.set(client, performance.now())
      return result
    } catch {
      return 'failed'
    } finally {
      active.delete(client)
    }
  }
}
