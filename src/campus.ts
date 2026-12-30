import { failure, type Reading } from './protocol.ts'

type Source = (signal: AbortSignal) => Promise<Reading>
type Revision = () => Promise<string | null>
const MINUTE = 60_000
const BACKOFF = [5_000, 15_000, 30_000, MINUTE, 2 * MINUTE, 5 * MINUTE, 10 * MINUTE]

// A rollover invalidates amounts, even when the last successful snapshot is still cached.
export function expireWindows(data: Reading, now: number): Reading {
  if (!data.meters.some(m => m.until !== null && m.until <= now)) return data
  return {
    ...data, issue: data.issue ?? 'syncing',
    meters: data.meters.map(m => m.until === null || m.until > now ? m
      : { ...m, used: null, remaining: null, percent: null, until: null })
  }
}

// The worker serializes polls. Keep only this worker's last sanitized reading for this login.
export function campusSync(load: Source, revision?: Revision, now: () => number = Date.now) {
  let scope: string | null = null
  let previous: Reading | undefined
  let lastGood: Reading | undefined
  let newestSnapshot = 0
  let checked = 0
  let allowed = 0
  // The server's cooldown survives a rotation, including a transient sign-out.
  let cooldown = 0
  let failures = 0

  function reset(next: string | null) {
    scope = next
    previous = lastGood = undefined
    checked = allowed = failures = newestSnapshot = 0
  }

  function next(interval: number) {
    if (!previous) return 0
    // A local session can become ready independently of the selected network
    // interval. A missing or expired session never sends an HTTP request.
    if (previous.issue === 'authPending' || previous.issue === 'authRead' || previous.issue === 'authExpired') {
      return Math.max(allowed, checked + 30_000)
    }
    const due = previous.retryAt ?? (previous.issue === 'syncing'
      ? allowed : Math.max(allowed, checked + interval * MINUTE))
    return previous.meters.reduce((soonest, m) => Math.min(soonest, m.until ?? Infinity), due)
  }

  function notReady(issue: 'authRead' | 'authPending') {
    reset(null)
    checked = now()
    return previous = failure(issue)
  }

  // Also check when a sibling request finishes later, and between long polls.
  // Keep file identity local. Never post the revision to the panel.
  async function change() {
    if (!revision) return
    try {
      if (await revision() !== scope) return 'authPending' as const
    } catch { return 'authRead' as const }
  }

  async function confirm(): Promise<Reading | undefined> {
    const issue = await change()
    if (issue) return notReady(issue)
  }

  async function read(signal: AbortSignal): Promise<Reading> {
    if (revision) {
      let current
      try { current = await revision() } catch { return notReady('authRead') }
      if (!current) return notReady('authPending')
      if (current !== scope) reset(current)
      if (previous?.issue === 'authExpired') {
        // Only the official client can renew it. Recheck file metadata, not its contents.
        checked = now()
        return previous
      }
    }
    if (previous && now() < allowed) return previous = expireWindows(previous, now())
    if (now() < cooldown) {
      allowed = cooldown
      return previous = { ...failure('busy'), retryAt: cooldown }
    }

    let result: Reading
    try {
      result = await load(signal)
    } catch (error) {
      result = failure(error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'unavailable')
    }
    const hint = result.retryAfterMs ?? 0
    cooldown = now() + Math.max(hint, result.issue === 'busy' ? BACKOFF[Math.min(failures, BACKOFF.length - 1)] : 0)
    const changed = await confirm()
    if (changed) return changed
    checked = now()
    if (result.issue === 'login' || result.issue === 'blocked' || result.issue === 'forbidden' ||
        result.issue === 'incompatible' || result.issue === 'authPending' || result.issue === 'authRead' || result.issue === 'authExpired') {
      lastGood = undefined
      failures = 0
      allowed = checked + hint
    } else if (result.issue && result.issue !== 'syncing') {
      const delay = BACKOFF[Math.min(failures++, BACKOFF.length - 1)]
      allowed = checked + Math.max(delay, hint)
      if (lastGood) {
        result = { ...expireWindows(lastGood, checked), cached: true, issue: result.issue, retryAfterMs: result.retryAfterMs }
      }
      result = { ...result, retryAt: allowed }
    } else {
      failures = 0
      allowed = checked + Math.max(MINUTE, hint)
      // A confirmed empty list also has a timestamp. A lagging server must not
      // restore retired tiers or limits, even after an intervening outage.
      lastGood = undefined
      const stamp = result.updatedAt
      if (newestSnapshot > checked) newestSnapshot = 0
      if (stamp != null && stamp < newestSnapshot) {
        return previous = { ...failure('olderSnapshot'), updatedAt: stamp, retryAt: allowed }
      }
      // Preserve legacy undated readings. A fast platform clock must not lock
      // out subsequent snapshots when it returns to normal.
      if (stamp != null && stamp <= checked) newestSnapshot = stamp
      if (result.meters.some(m => m.used !== null)) {
        result = { ...result, validAt: checked }
        lastGood = result
      }
    }
    previous = result
    return result
  }
  return { read, next, confirm, change }
}
