// Only this small, sanitized data model crosses the worker/panel boundary.
export const INTERVALS = [1, 3, 5, 10] as const
export type Interval = typeof INTERVALS[number]
export type DesktopClient = 'tokenworks' | 'qoder-cn'
export type LaunchResult = 'started' | 'missing' | 'unverified' | 'unsupported' | 'failed' | 'busy'
export type Issue = 'login' | 'missing' | 'timeout' | 'network' | 'busy' | 'unsupported'
  | 'unavailable' | 'invalid' | 'blocked' | 'syncing' | 'olderSnapshot'
  | 'authPending' | 'authRead' | 'authExpired' | 'forbidden' | 'incompatible'

export function stableVersion(value: unknown): value is string {
  return typeof value === 'string' && /^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/.test(value)
}

export type Meter = {
  kind: 'window' | 'plan' | 'addon' | 'org' | 'dedicated'
  label: string
  used: number | null
  limit: number | null
  remaining: number | null
  percent: number | null
  until: number | null
  available?: boolean
  invalidExpiry?: true
}

export type Reading = {
  meters: Meter[]
  issue?: Issue
  // Server snapshot time for TokenWorks, separate from our poll time.
  updatedAt?: number | null
  rpm?: number | null
  tpm?: number | null
  parallel?: number | null
  unlimited?: ('rpm' | 'tpm' | 'parallel')[]
  retryAfterMs?: number
  retryAt?: number
  cached?: boolean
  validAt?: number
  // Qoder's account-wide fields can differ from an individual credit bucket.
  plan?: string
  expiresAt?: number | null
  overall?: number | null
  exceeded?: boolean
}

export type Snapshot = {
  tokenworks: Reading | null
  qoder: Reading | null
  checkedAt: number | null
  interval: Interval
  refreshing: boolean
  versions?: { installed: string | null; latest: string | null }
}

export function failure(issue: Issue): Reading {
  return { meters: [], issue }
}

declare module 'orca' {
  interface PluginRequests {
    'usage.get': { output: Snapshot }
    'usage.refresh': { output: Snapshot }
    'usage.interval': { input: { minutes: number }; output: Snapshot }
    'usage.launch': { input: DesktopClient; output: LaunchResult }
  }
  interface PluginPanelEvents {
    'usage.changed': Snapshot
  }
}
