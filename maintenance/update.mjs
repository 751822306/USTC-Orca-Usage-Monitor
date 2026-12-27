// Windows maintainer entry point. Never imported by the plugin.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, rmdirSync, writeFileSync
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import {
  Stop, buildLabel, deploy, inventory, physical, requireSafe, validateLive, withPrevious
} from './transaction.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const key = 'local.cn-usage-monitor'
const repository = '751822306/USTC-Orca-Usage-Monitor'
const remote = 'https://github.com/' + repository + '.git'
const manifest = '57111d359f630e71ba1b4cdbe863f7215c64da62d5cc3517b3c470a23dd501a6'
const version = '0.3.0'
const text = file => readFileSync(file, 'utf8')
const json = file => {
  physical(file, false)
  return JSON.parse(text(file))
}
const wait = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

function run(exe, args, label, cwd, extra = {}) {
  const result = spawnSync(exe, args, {
    cwd, shell: false, windowsHide: true, timeout: 60_000, maxBuffer: 8 * 1024 * 1024,
    encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1', ...extra }
  })
  requireSafe(!result.error && result.status === 0, label + (result.status === 3
    ? ' needs approval. Stop and review in Orca' : ' failed or timed out'))
  return result.stdout.trimEnd()
}

function local(plan) {
  const env = process.env
  const system = join(env.SystemRoot, 'System32')
  const cli = join(env.LOCALAPPDATA, 'Programs', 'orca', 'resources', 'bin', 'orca.exe')
  const vault = join(env.LOCALAPPDATA, 'cn-usage-monitor-backups')
  const host = join(env.APPDATA, 'orca')
  const folder = join(host, 'plugins', key)
  const meta = join(root, '.git')
  const gitExe = join(env.ProgramFiles, 'Git', 'cmd', 'git.exe')
  const gh = join(env.ProgramFiles, 'GitHub CLI', 'gh.exe')
  const ps = join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const git = (...args) => run(gitExe, ['--no-optional-locks', '-C', root, ...args], 'Git verification', system)
  const api = endpoint => JSON.parse(run(gh, ['api', '--hostname', 'github.com', 'repos/' + repository + '/' + endpoint],
    'GitHub release check', system))
  function orca(command, ...args) {
    const result = JSON.parse(run(cli, ['plugin', command, ...args, '--json'], 'Orca ' + command, system))
    requireSafe(result.ok, 'Orca refused ' + command)
    return result.result
  }
  function safety() {
    for (const path of [root, meta, vault, folder]) physical(path)
    physical(dirname(gitExe)) // Git for Windows also hard-links git.exe under mingw64.
    for (const path of [gh, cli]) physical(path, false)
    requireSafe(!Object.keys(env).some(name => /^GIT_(DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|CONFIG_|ALTERNATE_OBJECT)/i.test(name)),
      'Git environment overrides detected')
    // Static script, no interpolated shell arguments. No process details leave this check.
    run(ps, ['-NoProfile', '-NonInteractive', '-Command', [
      "$ErrorActionPreference='Stop'",
      '$acl=Get-Acl -LiteralPath $env:USAGE_VAULT',
      '$me=[Security.Principal.WindowsIdentity]::GetCurrent().User',
      'if (!$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]) -ne $me) {exit 1}',
      'foreach($r in $acl.Access){if($r.AccessControlType -eq "Allow" -and $r.IdentityReference.Translate([Security.Principal.SecurityIdentifier]) -ne $me){exit 1}}',
      '$sig=Get-AuthenticodeSignature -LiteralPath $env:USAGE_CLI',
      'if($sig.Status -ne "Valid" -or $sig.SignerCertificate.Subject -notlike "CN=SignPath Foundation,*" -or (Get-Item -LiteralPath $env:USAGE_CLI).VersionInfo.ProductName -ne "Orca"){exit 1}',
      '$other=Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -notin $PID,[int]$env:USAGE_PID -and ($_.Name -match "^git(-.*)?\\.exe$" -or $_.Name -in "node.exe","orca.exe" -and $_.CommandLine -match "orca(\\.exe)?[\\x22 ]+plugin (update|install|uninstall|reload)|maintenance[\\\\/]update\\.mjs") }',
      'if($other){exit 1}'
    ].join('; ')], 'Exclusive access, Orca signature or private backup ACL', system,
    { USAGE_PID: String(process.pid), USAGE_VAULT: vault, USAGE_CLI: cli })
    requireSafe(!readdirSync(meta).some(name => /lock$|^(MERGE|REBASE|CHERRY|REVERT|rebase|sequencer|BISECT|usage-recovery-)/.test(name)),
      'Repository operation or unfinished recovery detected')
  }

  function upstream() {
    requireSafe(resolve(git('rev-parse', '--show-toplevel')) === root && resolve(git('rev-parse', '--absolute-git-dir')) === meta
      && git('remote', 'get-url', '--all', 'origin') === remote
      && git('remote', 'get-url', '--push', '--all', 'origin') === remote, 'Wrong repository or remote')
    requireSafe(git('ls-remote', 'origin', 'HEAD', 'refs/heads/main') === plan.commit + '\tHEAD\n' + plan.commit + '\trefs/heads/main',
      'GitHub HEAD/main mismatch')
    const releases = api('releases?per_page=100')
    requireSafe(releases.length === 1 && releases[0].tag_name === 'v' + version && !releases[0].draft && !releases[0].prerelease
      && api('actions/runs?per_page=1').total_count === 0 && api('pulls?state=open&per_page=1').length === 0,
    'Release or concurrent repository activity. Re-review required')
  }

  function clean() {
    requireSafe(git('branch', '--show-current') === 'main' && git('rev-parse', 'HEAD') === plan.commit
      && git('rev-parse', 'origin/main') === plan.commit && !git('status', '--porcelain=v1', '-uall')
      && !/^(?!H )/m.test(git('ls-files', '-v')) && git('worktree', 'list', '--porcelain').split('worktree ').length === 2,
    'Dirty, hidden, divergent or concurrent working tree')
    git('merge-base', '--is-ancestor', plan.previous, plan.commit)
  }

  // Bind each file to the reviewed Git blob, including files marked assume-unchanged.
  // The local SDK declarations and existing probe must be identical in both trees.
  function tracked(dir, commit, files) {
    const extras = new Map(files)
    for (const line of git('ls-tree', '-r', '-z', commit).split('\0').filter(Boolean)) {
      const item = /^100644 blob ([a-f0-9]{40})\t([a-zA-Z0-9_./-]+)$/.exec(line)
      requireSafe(item && extras.delete(item[2]), 'Missing, unsafe or unsupported tracked file')
      const bytes = readFileSync(join(dir, item[2]))
      requireSafe(createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex') === item[1],
        'Local customization or unreviewed build')
    }
    for (const name of extras.keys()) requireSafe(/^(?:probe\.mjs|\.orca\/(?:\.gitignore|types\/(?:tsconfig\.json|orca(?:-[a-z]+)?\/index\.d\.ts)))$/.test(name),
      'Unreviewed local file')
    return extras
  }

  function inspect(dir, hash, files) {
    requireSafe(files.get('orca-plugin.json') === manifest, 'Manifest or permissions changed')
    const r = orca('inspect', dir)
    requireSafe(r.valid && !r.errors.length && r.plugin.pluginKey === key && r.plugin.version === version
      && r.plugin.grants.execution === 'trusted-worker' && !r.plugin.grants.capabilities.length
      && r.fileCount === files.size && r.contentHash === hash, 'Orca content, file count or grants mismatch')
  }
  function pointer() {
    const path = join(folder, 'current')
    physical(path, false)
    const hash = text(path)
    requireSafe(/^[a-f0-9]{64}$/.test(hash), 'Invalid active pointer')
    return hash
  }
  function live(hash, running = true) {
    const plugins = orca('list', '--environment', 'local').plugins.filter(p => p.pluginKey.endsWith('.cn-usage-monitor'))
    requireSafe(plugins.length === 1, 'Missing or duplicate plugin')
    const plugin = plugins[0]
    const entry = json(join(dirname(folder), 'plugins.lock.json')).plugins[key]
    const provenance = json(join(folder, '.install-provenance', hash + '.json'))
    const data = existsSync(join(host, 'plugins-data', key))
    validateLive({ plugin, entry, provenance, pointer: pointer(), root, version, data }, hash, running)
    return { entry, provenance, data }
  }

  function panels(dir, build) {
    const r = orca('check', dir)
    const names = r.panels.map(p => p.scenario)
    requireSafe(r.valid && !r.errors.length && ['personal', 'cached', 'expiredSession', 'waiting'].every(s => names.includes(s)),
      'Missing panel scenarios')
    for (const p of r.panels) {
      const view = JSON.stringify(p.tree)
      requireSafe(p.panel === 'usage' && !p.issues.length && !p.warnings.length && view.includes('打开词元工坊')
        && view.includes('打开 Qoder CN') && view.includes('自动刷新') && (!build || view.includes(build)),
      'Panel regression or unexpected build')
    }
  }

  const label = buildLabel(root)
  let previous, candidate, original, backup
  function source() {
    clean()
    const files = inventory(root, true)
    if (candidate) requireSafe(isDeepStrictEqual(candidate, files), 'Candidate drift')
    inspect(root, plan.candidate, files)
    requireSafe(text(join(root, 'src', 'build.ts')) === "export const BUILD = '" + label + "'\n"
      && label === buildLabel(root), 'Stale build label')
    candidate = files
    return tracked(root, plan.commit, files)
  }

  function saved() {
    const copy = join(backup, 'installed')
    const files = inventory(copy)
    requireSafe(isDeepStrictEqual(previous, files) && isDeepStrictEqual(json(join(backup, 'state.json')), original),
      'Private backup verification failed')
    inspect(copy, plan.installed, files)
    return copy
  }

  const update = () => orca('update', key, '--environment', 'local')
  let initial = true
  let attempted = false
  const io = {
    pointer,
    guard(hash) {
      safety()
      if (initial || (backup && !attempted)) upstream()
      initial = false
      const extras = source()
      const old = hash !== plan.candidate
      const dir = join(folder, hash)
      const files = inventory(dir)
      inspect(dir, hash, files)
      const untracked = tracked(dir, old ? plan.previous : plan.commit, files)
      requireSafe(isDeepStrictEqual(extras, untracked), 'Local SDK or private file differs')
      if (old) {
        for (const name of files.keys()) requireSafe(candidate.has(name), 'Removed file needs separate recovery review')
        const target = join(folder, plan.candidate)
        if (existsSync(target)) requireSafe(isDeepStrictEqual(inventory(target), candidate), 'Existing target modified')
        previous = files
      } else requireSafe(isDeepStrictEqual(files, candidate), 'Installed files differ from candidate')
      const records = live(hash)
      if (old && !original) original = records
      if (backup && !attempted) saved()
      return JSON.stringify(records)
    },
    test() {
      requireSafe(orca('validate', root).valid, 'Invalid manifest')
      const tests = orca('test', root)
      requireSafe(tests.code === 0 && tests.files.length >= 6, 'Incomplete plugin tests')
      panels(root, label)
      run(process.execPath, ['--test', join(root, 'maintenance', 'transaction.test.mjs')], 'Maintenance tests', root)
    },
    backup() {
      backup = mkdtempSync(join(vault, 'verified-'))
      physical(backup)
      const target = join(backup, 'installed')
      for (const name of previous.keys()) {
        const file = join(target, name)
        mkdirSync(dirname(file), { recursive: true })
        copyFileSync(join(folder, plan.installed, name), file, constants.COPYFILE_EXCL)
      }
      writeFileSync(join(backup, 'state.json'), JSON.stringify(original), { flag: 'wx' })
      writeFileSync(join(backup, 'plan.json'), JSON.stringify(plan), { flag: 'wx' })
      saved()
      console.log('Private backup verified', basename(backup))
    },
    update() {
      clean()
      requireSafe(isDeepStrictEqual(inventory(root, true), candidate)
        && isDeepStrictEqual(live(plan.installed), original), 'Source or installation moved before update')
      attempted = true
      update()
    },
    health(hash) {
      const dir = join(folder, hash)
      for (let i = 0; ; i++) {
        try { live(hash); break } catch (error) {
          if (i >= 10) throw error
          wait(500)
        }
      }
      const files = inventory(dir)
      requireSafe(isDeepStrictEqual(files, hash === plan.candidate ? candidate : previous), 'Installed tree mismatch')
      inspect(dir, hash, files)
      panels(dir, hash === plan.candidate ? label : undefined)
      wait(1200)
      live(hash)
    },
    rollback() {
      safety()
      source()
      const copy = saved()
      live(plan.candidate, false)
      requireSafe(isDeepStrictEqual(inventory(join(folder, plan.candidate)), candidate), 'Unexpected installed changes')
      const old = join(folder, plan.installed)
      if (existsSync(old)) requireSafe(isDeepStrictEqual(inventory(old), previous), 'Rollback target customized')
      withPrevious(root, copy, previous, candidate, () => {
        inspect(root, plan.installed, previous)
        live(plan.candidate, false)
        update()
      })
    }
  }

  safety()
  const lock = join(vault, 'updating')
  try { mkdirSync(lock) } catch { throw new Stop('Updater already running or vault unavailable') }
  try {
    const result = deploy(io, plan)
    console.log(result, label, plan.candidate)
  } finally {
    rmdirSync(lock)
  }
}

try {
  requireSafe(process.cwd() === root && basename(root) === 'cn-usage-monitor', 'Run from the physical plugin root')
  const flag = { type: 'boolean', default: false }
  const value = { type: 'string' }
  const { values } = parseArgs({ options: {
    'print-build': flag, 'reviewed-tested-redacted': flag, apply: flag,
    installed: value, previous: value, candidate: value, commit: value
  } })
  if (values['print-build'] && process.argv.length === 3) console.log(buildLabel(root))
  else {
    requireSafe(process.platform === 'win32' && !values['print-build'] && values['reviewed-tested-redacted']
      && [values.commit, values.previous].every(s => /^[a-f0-9]{40}$/.test(s))
      && [values.installed, values.candidate].every(s => /^[a-f0-9]{64}$/.test(s)),
    'Expected reviewed commit, previous commit, installed and candidate hashes, and review attestation')
    local(values)
  }
} catch (error) {
  console.error(error instanceof Stop ? error.message : 'Stopped. Check arguments, local prerequisites and private backup')
  process.exitCode = 1
}
