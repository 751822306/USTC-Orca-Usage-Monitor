import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { loginRevision, queryTokenWorks } from './tokenworks.ts'
import { campusSync } from './campus.ts'
import { installedVersion, latestVersion } from './releases.ts'
import { queryQoder } from './qoder.ts'
import { statusItem } from './display.ts'
import { INTERVALS, failure, type Reading, type Snapshot } from './protocol.ts'

const PUBLISHED = '751822306.cn-usage-monitor'
const FOLDER = 'local.cn-usage-monitor'
type Target = typeof PUBLISHED | typeof FOLDER
type Invoke = (args: string[]) => Promise<'opened' | 'absent' | 'failed'>

// Host API v1.10 has no panels.open(). Try only the two known install identities.
// A timeout, refusal or missing workspace must never launch a second command.
export async function showUsage(invoke: Invoke): Promise<string | undefined> {
  const show = (key: Target) => invoke(['plugin', 'open', key, '--panel', 'usage', '--environment', 'local', '--json'])
  const first = await show(PUBLISHED)
  if (first === 'opened' || (first === 'absent' && await show(FOLDER) === 'opened')) return
  return '请先打开本地工作区，再点击右侧栏的「词元 & Qoder 用量」。'
}

async function openPanel(): Promise<string | undefined> {
  const configured = process.env.ORCA_CLI_COMMAND
  const root = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
  const cli = configured && isAbsolute(configured) && /[\\/]orca\.exe$/i.test(configured)
    ? configured : join(root, 'Programs', 'orca', 'resources', 'bin', 'orca.exe')
  return showUsage(args => new Promise(resolve => {
    execFile(cli, args, { shell: false, windowsHide: true, timeout: 8000, maxBuffer: 65536 },
      (error, stdout, stderr) => {
        if (!error) return resolve('opened')
        try {
          const response = JSON.parse(stdout || stderr)
          if (response?.error?.code === 'plugin_not_found') return resolve('absent')
        } catch { /* Never forward CLI diagnostics to the UI. */ }
        resolve('failed')
      })
  }))
}

type Source = (signal: AbortSignal) => Promise<Reading>
type Services = {
  tokenworks: Source
  qoder: Source
  open: typeof openPanel
  revision?: typeof loginRevision
  versions?: (signal: AbortSignal) => Promise<Snapshot['versions']>
}

async function safeRead(source: Source, signal: AbortSignal) {
  try {
    return await source(signal)
  } catch {
    // Errors from a process, a JSON parser or a request can contain private data.
    return failure('unavailable')
  }
}

export function attach(orca: OrcaWorkerApi, services: Services) {
  const controller = new AbortController()
  const { signal } = controller
  let state: Snapshot = {
    interval: INTERVALS[0], tokenworks: null, qoder: null, checkedAt: null, refreshing: false
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: Promise<Snapshot> | undefined
  const school = campusSync(services.tokenworks, services.revision)
  let qoderChecked = 0
  let nextVersionCheck = 0

  function schedule(delay?: number) {
    clearTimeout(timer)
    if (signal.aborted) return
    const qoderDue = state.qoder?.meters.reduce((due, m) =>
      m.available !== false && m.until ? Math.min(due, m.until) : due, qoderChecked + state.interval * 60_000)
    const due = Math.min(school.next(state.interval), qoderDue ?? 0)
    timer = setTimeout(() => { void refresh(false) }, delay ?? Math.max(0, due - Date.now()))
    timer.unref?.()
  }

  async function publish() {
    if (signal.aborted) return
    orca.panels.post('usage.changed', state)
    await orca.host.call('statusBar.update', statusItem(state)).catch(() => {})
  }

  async function poll(manual: boolean) {
    clearTimeout(timer)
    const now = Date.now()
    const checkSchool = manual || !state.tokenworks || now >= school.next(state.interval)
    const checkQoder = manual || !state.qoder || now >= qoderChecked + state.interval * 60_000 ||
      state.qoder.meters.some(m => m.available !== false && m.until !== null && m.until <= now)
    if (services.versions && now >= nextVersionCheck) {
      nextVersionCheck = now + 24 * 60 * 60_000
      void services.versions(signal).then(versions => {
        if (signal.aborted) return
        state = { ...state, versions }
        if (!state.refreshing) return publish()
      }).catch(() => {})
    }
    state = { ...state, refreshing: true }
    orca.panels.post('usage.changed', state)
    const [tokenworks, qoder] = await Promise.all([
      checkSchool ? school.read(signal) : state.tokenworks,
      checkQoder ? safeRead(services.qoder, signal) : state.qoder
    ])
    if (signal.aborted) return state
    if (checkQoder) qoderChecked = Date.now()
    state = { ...state, tokenworks, qoder, checkedAt: Date.now(), refreshing: false }
    await publish()
    schedule()
    return state
  }

  function refresh(manual = true) {
    // A timer tick, several panels and the refresh button share one in-flight poll.
    pending ??= poll(manual).finally(() => { pending = undefined })
    return pending
  }

  orca.panels.handle('usage.get', () => state.checkedAt === null ? refresh() : state)
  orca.panels.handle('usage.refresh', () => refresh())
  orca.panels.handle('usage.interval', async input => {
    const interval = INTERVALS.find(value => value === input?.minutes)
    if (interval && state.interval !== interval) {
      state = { ...state, interval }
      if (!pending) schedule()
      await publish()
    }
    return state
  })
  orca.commands.register('usage.open', services.open)
  // The status bar keeps the worker alive even if no panel has ever been opened.
  schedule(500)
  return () => {
    clearTimeout(timer)
    controller.abort()
  }
}

let dispose: (() => void) | undefined

export default function activate(orca: OrcaWorkerApi) {
  dispose = attach(orca, {
    tokenworks: queryTokenWorks, revision: loginRevision, qoder: queryQoder, open: openPanel,
    versions: async signal => {
      const [installed, latest] = await Promise.all([installedVersion(), latestVersion(signal)])
      return { installed, latest }
    }
  })
}

export function deactivate() {
  dispose?.()
  dispose = undefined
}
