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

export const OPEN_ARGS = ['plugin', 'open', 'local.cn-usage-monitor', '--panel', 'usage', '--environment', 'local', '--json']

// Host API v1.10 provides panel messaging but no panels.open(). Invoke only the
// local Orca CLI, with a fixed plugin key and arguments, on the user's command.
async function openPanel(): Promise<string | undefined> {
  const configured = process.env.ORCA_CLI_COMMAND
  const root = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
  const cli = configured && isAbsolute(configured) && /[\\/]orca\.exe$/i.test(configured)
    ? configured : join(root, 'Programs', 'orca', 'resources', 'bin', 'orca.exe')
  return new Promise(resolve => {
    execFile(cli, OPEN_ARGS, { shell: false, windowsHide: true, timeout: 8000, maxBuffer: 65536 }, error => {
      resolve(error ? '请先打开本地工作区，再点击右侧栏的「词元 & Qoder 用量」。' : undefined)
    })
  })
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
    const due = Math.min(school.next(state.interval), qoderChecked + state.interval * 60_000)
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
    const checkQoder = manual || !state.qoder || now >= qoderChecked + state.interval * 60_000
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
