// All examples are synthetic. No live worker requests, accounts or time-dependent fixtures.
import { defineCheck } from 'orca/testing'
import { failure, type Snapshot } from './protocol.ts'
import { parseTokenWorks, parseQoder } from './parse.ts'

const stamp = Date.UTC(2026, 5, 12, 2, 15)
const hour = 3_600_000

export function example(): Snapshot {
  return {
    interval: 1, checkedAt: stamp, refreshing: false,
    tokenworks: parseTokenWorks({
      status: 'ok', data_updated_at: stamp - 60_000,
      key: {
        budget_windows: [{ budget_duration: '3h', max_budget: 60, current_spend: 15, reset_at: stamp + hour }],
        rate_limits: { rpm_limit: 60, tpm_limit: 120000, max_parallel_requests: 4 }
      },
      account: { budget_duration: '24h', max_budget: 100, spend: 40, reset_at: stamp + 7 * hour }
    }, stamp),
    qoder: parseQoder({
      userType: 'teams', isQuotaExceeded: false,
      userQuota: { total: 1200, used: 1200, remaining: 0, expiresAt: stamp + 12 * 24 * hour },
      orgResourcePackage: { cap: 4000, used: 3200, remaining: 800, available: true }
    }, stamp)
  }
}

export const demos = {
  packageAvailable: example(),
  olderSnapshot: {
    ...example(),
    tokenworks: { ...failure('olderSnapshot'), updatedAt: stamp - 120_000, retryAt: stamp + 60_000 },
    qoder: parseQoder({
      isQuotaExceeded: true, userQuota: { remaining: 1 },
      orgResourcePackage: { available: true, cap: 20, used: 5 },
      addOnQuota: { remaining: 2 }, dedicatedResourcePackages: [{ remaining: 3 }]
    }, stamp)
  },
  uncertainExpiry: {
    ...example(),
    qoder: parseQoder({
      userQuota: { total: 20, used: 20 },
      orgResourcePackage: { cap: 100, used: 5, available: true, expiresAt: 'invalid' },
      addOnQuota: { total: 15, used: 3, expiresAt: stamp + hour }
    }, stamp)
  },
  exhausted: {
    ...example(),
    tokenworks: parseTokenWorks({ data_updated_at: stamp - 9 * 60_000, key: {
      budget_windows: [
        { budget_duration: '3h', max_budget: 20, current_spend: 20, reset_at: stamp + hour },
        { budget_duration: '1d', max_budget: 90, current_spend: 90, reset_at: stamp + 7 * hour }
      ]
    } }, stamp),
    qoder: parseQoder({
      userQuota: { total: 20, used: 20 },
      orgResourcePackage: { cap: 100, used: 100, available: true },
      addOnQuota: { total: 15, used: 3 }
    }, stamp)
  },
  missingReset: {
    ...example(),
    tokenworks: parseTokenWorks({ key: { budget_windows: [
      { budget_duration: '3h', max_budget: 20, current_spend: 21, reset_at: stamp + hour },
      { budget_duration: '1d', max_budget: 90, current_spend: 90 }
    ] } }, stamp),
    qoder: parseQoder({ userQuota: { remaining: 0 }, addOnQuota: { remaining: 12 } }, stamp)
  },
  emptyWindows: {
    ...example(),
    tokenworks: parseTokenWorks({ data_updated_at: stamp, key: {
      budget_windows: [], rate_limits: { rpm_limit: 5 }
    } }, stamp),
    qoder: parseQoder({
      userQuota: { total: 100, used: 100 },
      orgResourcePackage: { cap: 200, used: 20 }
    }, stamp)
  },
  personal: {
    ...example(), interval: 3,
    versions: { installed: '1.2.3', latest: '1.2.4' },
    tokenworks: parseTokenWorks({ data_updated_at: stamp - 30_000, key: {
      budget_windows: [
        { budget_duration: '3h', max_budget: 50, current_spend: 43, reset_at: stamp + hour },
        { budget_duration: '12h', max_budget: 150, current_spend: 78, reset_at: stamp + 5 * hour },
        { budget_duration: '1d', max_budget: 300, current_spend: 90, reset_at: stamp + 7 * hour }
      ], rate_limits: { rpm_limit: 40, tpm_limit: null, max_parallel_requests: 3 }
    } }, stamp),
    qoder: parseQoder({ userType: 'pro', userQuota: { total: 1000, used: 365 } }, stamp)
  },
  cached: {
    ...example(), tokenworks: {
      ...example().tokenworks!, issue: 'busy', cached: true, validAt: stamp - 50_000, retryAt: stamp + 30_000
    }, qoder: failure('login')
  },
  partial: {
    ...example(), tokenworks: parseTokenWorks({ key: {
      budget_windows: [
        { budget_duration: '3h', max_budget: 50, current_spend: 40, reset_at: stamp - 1 },
        { budget_duration: '24h', max_budget: 300, current_spend: 99 }
      ]
    } }, stamp),
    qoder: parseQoder({ userType: 'pro', userQuota: { total: 800, used: 270 },
      addOnQuota: { total: 500, used: 20 } }, stamp)
  },
  schoolOffline: { ...example(), tokenworks: failure('login') },
  upgradeRequired: { ...example(), tokenworks: failure('incompatible'), versions: { installed: '0.3.4', latest: null } },
  updateAvailable: { ...example(), tokenworks: failure('authExpired'), versions: { installed: '0.3.4', latest: '0.3.10' } },
  waiting: { ...example(), checkedAt: null, refreshing: true, tokenworks: null, qoder: null },
  expiredSession: { ...example(), tokenworks: failure('authExpired'), versions: { installed: '0.3.3', latest: '0.3.3' } },
  starting: { ...example(), tokenworks: failure('authPending'), qoder: failure('missing') },
  rollover: {
    ...example(), refreshing: true,
    tokenworks: parseTokenWorks({ key: { budget_windows: [
      { budget_duration: '3h', max_budget: 20, current_spend: 20, reset_at: stamp },
      { budget_duration: '1d', max_budget: 100, current_spend: 10, reset_at: stamp + hour }
    ] } }, stamp),
    qoder: parseQoder({
      userQuota: { total: 10, used: 10 },
      orgResourcePackage: { cap: 100, used: 40, available: true, expiresAt: stamp },
      addOnQuota: { total: 20, used: 5, expiresAt: stamp + hour }
    }, stamp)
  },
  unavailable: { ...example(), tokenworks: failure('login'), qoder: failure('unsupported') },
  refreshing: { ...example(), refreshing: true, tokenworks: failure('syncing'), qoder: failure('timeout') }
} satisfies Record<string, Snapshot>

export default defineCheck(Object.fromEntries(
  Object.entries(demos).map(([name, data]) => [name, { requests: { 'usage.get': data } }])
))
