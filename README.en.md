# USTC & Qoder Usage Monitor

[简体中文](README.md) · [Changelog](CHANGELOG.md) · [Release v0.3.0](https://github.com/751822306/USTC-Orca-Usage-Monitor/releases/tag/v0.3.0) · [MIT](LICENSE)

![USTC and Qoder Usage Monitor with its dual-ring gauge](assets/cover.png)

See your usage in the Orca status bar. Click the gauge or run **查看词元计划与 Qoder CN 用量** to open a separate sidebar with USTC budget windows, reset times and Qoder CN Credits. Orca's built-in usage popover stays untouched.

The current source adds **打开词元工坊** and **打开 Qoder CN** below each card heading, even if usage is unavailable. Only pressing the desktop button requests a launch. Acknowledgment means Windows accepted the request. The [TokenWorks](https://tokenworks.ustc.edu.cn/) and [Qoder CN](https://qoder.cn/) website links are separate choices. These controls are absent from the v0.3.0 release.

A free, unofficial community plugin by [751822306](https://github.com/751822306). No affiliation with or endorsement by USTC, Qoder or Orca. The interface is in Simplified Chinese. Times use Beijing time (UTC+8). All examples below use synthetic data.

![Personal plan and shared organization Credits in the dark sidebar](assets/dark.png)

## Install on Windows

Use Orca Desktop 1.4.248 or later with the Orca CLI, enable plugins under Settings → Plugins and have Git available for Git installs. Tested with Orca 1.4.323. No build or separate Node installation is required. macOS, Linux, remote hosts and headless servers are unsupported.

Sign in to either or both services under the Windows user running Orca.

- **USTC** — Sign in to [TokenWorks](https://tokenworks.ustc.edu.cn/) with an eligible university account.
- **Qoder CN** — Install the [CN CLI](https://docs.qoder.cn/cli/usage), launch `qoder-cn`, run `/login` and check `/usage`. The international client and IDE-only authentication are unverified.

For a new install, run this command in PowerShell. Existing local installations should follow the upgrade section.

```powershell
orca plugin install 751822306/USTC-Orca-Usage-Monitor@v0.3.0 --json
```

Expect `approval_required`. Verify the repository, version, publisher `751822306`, `trusted-worker` execution and empty `capabilities`. Review the host access below before running the returned command with its exact `--approve` fingerprint. Alternatively, use the GitHub repository URL in Orca's Plugins settings. Choose one source.

## Upgrade, migrate or remove

| Current source | How to update |
| --- | --- |
| GitHub version tag or community catalog | Run `orca plugin update 751822306.cn-usage-monitor --json`. Catalog installations follow the compatible version offered by that catalog. |
| Local 0.2.0 folder | In the original folder, check `git status` and `git remote -v`. With a clean checkout and the correct origin, run `git pull --ff-only` and then `orca plugin update local.cn-usage-monitor --json`. Keep the folder in place and avoid a second install. |
| Development folder | Keep using your folder or remove it from Development folders before installing a release. |

Check the identifier with `orca plugin list --json`. Orca derives the publisher from the GitHub owner or uses `local` for a folder. To switch sources, uninstall the old copy first and verify that only one gauge remains. Use `orca plugin uninstall local.cn-usage-monitor --json` or `orca plugin uninstall 751822306.cn-usage-monitor --json` for the installed identifier only. Orca removes that plugin's saved data. There are no persistent plugin preferences to transfer. Both external clients manage their own sign-ins.

## Reading the gauges

USTC [updates usage snapshots about once a minute](https://tokenworks.ustc.edu.cn/releases/0.3.2.html). If the gateway rejects a request for insufficient budget, its live count takes precedence. Amounts use the platform's units without assuming a currency.

The current source compares platform timestamps within a single authorization, including snapshots with an empty window list. If a snapshot is older, the panel hides budgets and rate limits and shows the next retry time. Equal timestamps can still carry updates. Missing and future timestamps keep their existing display behavior and do not set the reference time.

When [Qoder CN reports that the account has exhausted its available Credits](https://docs.qoder.cn/cli/sdk/cost-usage), the current source hides spendable balances even if a shared pool still holds Credits. Usage, totals and percentages remain visible. Balances return when the account has access again.

- **USTC windows** show spend, limit, remaining budget and the next reset. Equal durations with compatible limits and resets merge conservatively. Conflicting limits or resets stay separate. Windows can count the same transaction. Do not sum them or convert budget units directly to tokens. The status bar normally shows the percentage used for the valid window with the smallest known balance. A partial snapshot shows 同步中 (syncing).
- **When to check again** Multiple exhausted windows can restrict usage even after the first resets. The panel keeps all reset times and suggests checking after the last exhausted window resets. It flags missing reset times and skips predictions for cached readings. The gateway determines actual availability.
- **Rate limits** show requests per minute (RPM), tokens per minute (TPM) and concurrent requests. 不限 means explicitly unlimited. A dash means unknown. Zero and overspend have distinct displays. An explicitly empty window list clears old tiers. Invalid or elapsed reset times hide the affected amounts until the next valid snapshot. Unknown percentages have no progress bar.
- **Qoder CN** separates plan, add-on, shared organization and dedicated Credits. The status bar keeps the plan visible and favors available packages with a positive balance. An add-on or dedicated package can appear when the shared pool is empty. 余 marks a remaining amount when no percentage is known. Other members may spend shared Credits. Only `isQuotaExceeded: true` marks the whole account exhausted. Packages can expire separately. Unknown shared availability is marked. Session spend is never used to infer the balance.
- **有效期待核验** means the expiry could not be verified. Usage and totals stay visible. Refresh to check the balance. Older entries can omit the date. When both a subscription and a plan credit deadline are present, the earlier one applies. Independent packages keep their own deadlines.

![Pending windows, retries, retained readings and a login prompt in the light sidebar](assets/light.png)

## Refresh and troubleshooting

The default interval is one minute. Select 3, 5 or 10 minutes for the current worker session. A restart restores the default. The clients are queried independently with overlapping polls coalesced. A successful USTC result stays in memory for at least 60 seconds. Manual refresh respects that cache and server waits, while querying Qoder CN again. The panel shows the difference between the USTC snapshot time and the end of the latest local check. This age updates on each check.

| Symptom | Action |
| --- | --- |
| Busy, offline or timed out | A previous valid school reading is labeled as cached. Retry waits use the longer of local backoff and `Retry-After`, bounded to 5 seconds through 10 minutes. Amounts expire at reset. Pending snapshots are checked again after the cache floor. |
| Sign-in required, disabled or missing | Check each client and refresh. A changed or rejected USTC login or disabled key invalidates the cached reading. One service can work while the other is unavailable. |
| TokenWorks is running but authorization has expired or is pending | Open your account at the bottom left of TokenWorks, view [remaining usage](https://tokenworks.ustc.edu.cn/guide/), then refresh the sidebar. Sign in only if prompted by the client. The plugin rechecks local authorization every 30 seconds without querying USTC while waiting. |
| A window resets or a package expires during refresh | The sidebar and status bar drop the old window amounts and mark expired packages unavailable. Other valid windows and packages remain visible. |
| The panel loses its connection to the plugin | The panel hides old balances and recheck advice but keeps the last check time. Click Refresh to retry. If the connection still fails, restart the plugin. |
| Missing or incompatible CLI | Check the default path below and update the CN CLI. Compare `/usage` or Settings → Usage on [qoder.cn](https://qoder.cn/). |
| Gauge does not open or appears twice | Open a local workspace and check the Orca CLI. Keep one installation, including any development folders. The sidebar can also be opened directly. |

## Host access and privacy

A `trusted-worker` runs code as your operating-system user in a separate process. `capabilities: []` requests no additional Orca API grants. The worker can still access the host. Review its source before approving.

| Purpose | Access |
| --- | --- |
| USTC usage | Reads metadata and contents of `%APPDATA%\tokenworks-desktop-harness\.credentials.yaml`, parsing only `DSH_OIDC_USTC_SESSION`. The valid access token goes to the fixed [id.ustc.edu.cn usage endpoint](https://id.ustc.edu.cn/ai/api/v1/usage) over HTTPS GET. Redirects are rejected. No session renewal, credential writes or model-key queries. |
| Release hint | Runs Windows `reg.exe` to find the installed TokenWorks version in the current user's uninstall registry. At startup and roughly every 24 hours, an anonymous GET reads the [university release index](https://tokenworks.ustc.edu.cn/releases/). Only stable version numbers are compared. Unrecognized results remain unverified. The plugin never downloads or installs updates. |
| Qoder CN | Runs `bin\qoderclicn\qoderclicn.exe --sdk` under `%USERPROFILE%\.qoder-cn` with an allowlisted environment. The only steps are initialization, an account usage query and shutdown. The client controls authentication, networking, proxy use and its own local state. Hosts may vary by client and configuration. The plugin makes no direct HTTP requests to Qoder. |
| Orca | Updates its own item via `statusBar.update`. On click, the local CLI opens panel `usage`, trying the folder identifier only when the published plugin is absent. Website links open only on user action. |
| Desktop buttons | The plugin accepts two fixed targets from its usage panel. Windows PowerShell checks the current user's installation registration, local fixed-drive path, product, version and Authenticode signer. The verified desktop executable starts directly with no arguments. Supported layouts are stable TokenWorks and versioned Qoder CN. If verification fails, try the Start menu. Websites never open automatically. |

The plugin retains filtered readings, status and version data in worker memory until shutdown. It writes no usage files or credential logs and adds no tracking or analytics. Orca and external clients have their own storage and logging policies. No workspace, prompts or conversation content are collected. No inference requests, quota resets, voucher redemption, private keys or personal billing fallback. Redact identities, readings, credentials and logs before reporting an issue.

## Recovery and local maintenance

Between polls the worker checks local authorization metadata about every 30 seconds. Changes discard previous readings and trigger a shared refresh subject to server cooldowns. TokenWorks [0.3.4](https://tokenworks.ustc.edu.cn/releases/0.3.4.html) addresses model gateway keys. Local grant expiry and usage endpoint responses 401, 403 and 426 are separate states. The worker rechecks the installed version hourly and retries unavailable release metadata after an hour. Announcements can precede the Windows rollout. The sidebar only flags a newer announcement. Check for updates in TokenWorks to confirm availability.

The sidebar footer shows the release and a deterministic runtime source digest. Windows local-path maintainers can follow the [verified deployment procedure](README.md#维护者本机更新). Use Node 24 and run `node maintenance/update.mjs --print-build` before review. Pin the original and reviewed Git commits and Orca content hashes. After review, strict type checks, tests, redaction and a verified push, run `node maintenance/update.mjs --previous OLD_SHA --installed OLD_HASH --commit NEW_SHA --candidate NEW_HASH --reviewed-tested-redacted` from the root. Append `--apply` for a backed-up single-plugin update. The same command skips unchanged content. Conflicts or approval changes stop deployment. Keep the private backup if automatic recovery cannot verify the original.

## References and checks

Behavior was compared with TokenWorks 0.3.3 and USTC notes on [budget windows](https://tokenworks.ustc.edu.cn/releases/0.2.103.html), [snapshot caching](https://tokenworks.ustc.edu.cn/releases/0.2.108.html) and [retries](https://tokenworks.ustc.edu.cn/releases/0.3.1.html). The Qoder CN adapter uses daemon v2 messages compatible with `@qodercn-ai/qodercn-agent-sdk` 1.0.63. See [account usage](https://docs.qoder.cn/cli/sdk/cost-usage), [authentication](https://docs.qoder.cn/cli/sdk/authentication) and [Credits](https://docs.qoder.cn/product-overview/credits). Client protocols and paths can change.

Run these checks in a clean copy. Tests and panel scenarios use synthetic inputs. Type checking requires development copies of TypeScript and `@types/node`. Generated types and dependencies stay out of the release.

```powershell
orca plugin validate . --json
orca plugin inspect . --json
orca plugin test . --json
orca plugin check . --json
orca plugin types . --json
tsc -p .
```

Reproduce the panel states from [panel.check.ts](src/panel.check.ts) with a hidden or minimized Orca Desktop window and `orca plugin shot . --scenario personal --theme dark --width 410 --json`. Pair `personal` with `packageAvailable` in dark mode and `partial` with `cached` in light mode. The published layouts render `orca/testing`'s mounted `view.tree()` with the Orca 1.4.323 `PluginDeclarativeView` and its styles. The left column quotes `statusItem` output in an illustrative frame. Third-party product names and trademarks belong to their owners.
