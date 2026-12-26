// 'live' reaches the worker. The other isolated scenarios only exercise UI states.
import { defineCheck } from 'orca/testing'
import { failure, type Snapshot } from './protocol.ts'
import { parseTokenWorks, parseQoder } from './parse.ts'

export function example(): Snapshot {
  return {
    interval: 1, checkedAt: 1_800_000_000_000, refreshing: false,
    tokenworks: parseTokenWorks({
      status: 'ok', data_updated_at: 1_800_000_000,
      key: { budget_windows: [{ budget_duration: '3h', max_budget: 60, current_spend: 15 }] },
      account: { budget_duration: '24h', max_budget: 100, spend: 40 }
    }),
    qoder: parseQoder({
      userType: 'teams', isQuotaExceeded: false, totalUsagePercentage: 100,
      userQuota: { total: 1200, used: 1200, remaining: 0 },
      orgResourcePackage: { cap: 4000, used: 3200, remaining: 800, available: true }
    })
  }
}

export default defineCheck({
  live: {},
  packageAvailable: { requests: { 'usage.get': example() } },
  unavailable: { requests: { 'usage.get': {
    ...example(), tokenworks: failure('login'), qoder: failure('unsupported')
  } } },
  refreshing: { requests: { 'usage.get': {
    ...example(), refreshing: true, tokenworks: failure('syncing'), qoder: failure('timeout')
  } } }
})
