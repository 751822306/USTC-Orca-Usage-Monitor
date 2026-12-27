import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { loginRevision, queryTokenWorks } from './tokenworks.ts'
import { campusSync, expireWindows } from './campus.ts'
import { installedVersion, latestVersion, watchVersions } from './releases.ts'
import { queryQoder } from './qoder.ts'
import { statusItem } from './display.ts'
import { desktopHandler, launchDesktop } from './desktop.ts'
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
  launch: typeof launchDesktop
  revision?: typeof loginRevision
  versions?: { local: typeof installedVersion; remote: typeof latestVersion }
}

function nextExpiry(data: Reading | null) {
  return data?.meters.reduce((due, m) =>
    m.available !== false && m.until !== null ? Math.min(due, m.until) : due, Infinity) ?? Infinity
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
  let probe: ReturnType<typeof setTimeout> | undefined

  // The two sources can finish on opposite sides of a reset. Keep the original
  // deadlines for scheduling, but never publish their expired balances as usable.
  function current(now = Date.now()): Snapshot {
    const tokenworks = state.tokenworks && expireWindows(state.tokenworks, now)
    let qoder = state.qoder
    if (qoder && nextExpiry(qoder) <= now) {
      qoder = { ...qoder, meters: qoder.meters.map(m =>
        m.until !== null && m.until <= now ? { ...m, available: false } : m) }
    }
    return tokenworks === state.tokenworks && qoder === state.qoder ? state : { ...state, tokenworks, qoder }
  }

  function schedule(delay?: number) {
    clearTimeout(timer)
    if (signal.aborted) return
    const due = Math.min(school.next(state.interval), nextExpiry(state.qoder), qoderChecked + state.interval * 60_000)
    timer = setTimeout(() => { void refresh(false) }, delay ?? Math.max(0, due - Date.now()))
    timer.unref?.()
  }

  async function publish(view = current()) {
    if (signal.aborted) return
    orca.panels.post('usage.changed', view)
    await orca.host.call('statusBar.update', statusItem(view)).catch(() => {})
  }

  // A slow request must not postpone a local rollover or trigger a second poll.
  function showPending(updateBar = false) {
    if (signal.aborted || !state.refreshing) return
    const now = Date.now()
    const view = current(now)
    if (view === state && !updateBar) orca.panels.post('usage.changed', view)
    else void publish(view)
    const delay = Math.min(nextExpiry(view.tokenworks), nextExpiry(view.qoder)) - now
    if (delay <= 2_147_483_647) {
      timer = setTimeout(showPending, Math.ceil(delay))
      timer.unref?.()
    }
  }

  // Watch only local metadata during long intervals, even after an HTTP denial.
  // An unchanged grant must not alter the last check time or wake either service.
  async function checkGrant() {
    if (pending || signal.aborted) return
    const issue = await school.change()
    if (pending || signal.aborted) return
    if (!issue) return scheduleProbe()
    state = { ...state, tokenworks: failure(issue) }
    void refresh(false, true)
  }

  function scheduleProbe() {
    if (services.revision && !signal.aborted) {
      probe = setTimeout(checkGrant, 30_000)
      probe.unref?.()
    }
  }

  async function poll(manual: boolean, changed: boolean) {
    clearTimeout(timer)
    clearTimeout(probe)
    const now = Date.now()
    const checkSchool = manual || changed || !state.tokenworks || now >= school.next(state.interval)
    const checkQoder = manual || !state.qoder || now >= qoderChecked + state.interval * 60_000 ||
      nextExpiry(state.qoder) <= now
    state = { ...state, refreshing: true }
    showPending(changed)
    const [tokenworks, qoder] = await Promise.all([
      checkSchool ? school.read(signal) : state.tokenworks,
      checkQoder ? safeRead(services.qoder, signal) : state.qoder
    ])
    const invalidated = services.revision && await school.confirm()
    clearTimeout(timer)
    if (signal.aborted) return current()
    const checkedAt = Date.now()
    if (checkQoder) qoderChecked = checkedAt
    state = { ...state, tokenworks: invalidated ?? tokenworks, qoder, checkedAt, refreshing: false }
    await publish()
    schedule()
    scheduleProbe()
    return current()
  }

  function refresh(manual = true, changed = false) {
    // A timer tick, several panels and the refresh button share one in-flight poll.
    pending ??= poll(manual, changed).finally(() => { pending = undefined })
    return pending
  }

  orca.panels.handle('usage.get', () => state.checkedAt === null ? refresh() : current())
  orca.panels.handle('usage.refresh', () => refresh())
  orca.panels.handle('usage.launch', desktopHandler(services.launch))
  orca.panels.handle('usage.interval', async input => {
    const interval = INTERVALS.find(value => value === input?.minutes)
    if (interval && state.interval !== interval) {
      state = { ...state, interval }
      if (!pending) schedule()
      await publish()
    }
    return current()
  })
  orca.commands.register('usage.open', services.open)
  if (services.versions) {
    watchVersions(signal, services.versions.local, services.versions.remote, versions => {
      state = { ...state, versions }
      if (!state.refreshing && state.checkedAt !== null) orca.panels.post('usage.changed', current())
    })
  }
  // The status bar keeps the worker alive even if no panel has ever been opened.
  schedule(500)
  return () => {
    clearTimeout(timer)
    clearTimeout(probe)
    controller.abort()
  }
}

let dispose: (() => void) | undefined

export default function activate(orca: OrcaWorkerApi) {
  dispose = attach(orca, {
    tokenworks: queryTokenWorks, revision: loginRevision, qoder: queryQoder, open: openPanel, launch: launchDesktop,
    versions: { local: installedVersion, remote: latestVersion }
  })
}

export function deactivate() {
  dispose?.()
  dispose = undefined
}
