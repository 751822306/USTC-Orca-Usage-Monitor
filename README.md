# 中国科大词元计划与 Qoder 用量监控

[English](README.en.md) · [版本记录](CHANGELOG.md) · [下载 v0.3.0](https://github.com/751822306/USTC-Orca-Usage-Monitor/releases/tag/v0.3.0) · [MIT](LICENSE)

![双环仪表与 USTC & Qoder Usage Monitor 标题](assets/cover.png)

在 Windows 版 Orca 状态栏查看用量。点击状态栏或运行「查看词元计划与 Qoder CN 用量」，从独立侧栏查看每档预算、重置时间和资源包。插件不改动 Orca 的原生用量弹窗。

当前源码在两张卡片的标题下提供「打开词元工坊」和「打开 Qoder CN」。无需先读到额度。点击桌面按钮才会请求启动，提示已发送仅表示系统接收了请求。另有独立的[词元工坊网页](https://tokenworks.ustc.edu.cn/)和 [Qoder CN 网页](https://qoder.cn/)，需自行点击。v0.3.0 发布包未包含这些入口。

这是 [751822306](https://github.com/751822306) 维护的免费社区插件，与中国科学技术大学、Qoder 和 Orca 均无隶属或背书关系。界面为中文。所有时间采用北京时间（UTC+8），下图均使用合成数据。

![深色面板中的个人套餐和组织共享资源包](assets/dark.png)

## 安装

需要 Windows 桌面版 Orca 1.4.248 或更高版本、可用的 Orca CLI，以及用于 Git 安装的 Git。已在 Orca 1.4.323 测试。请在设置的插件页启用插件。暂不支持 macOS、Linux、远程主机和无窗口服务器。无需安装 Node.js 或编译插件。

两个服务分别登录，按需使用一个或两个。

- **词元计划**　安装[校方词元工坊](https://tokenworks.ustc.edu.cn/)，在同一 Windows 用户下登录获授权的学校账号。
- **Qoder CN**　安装 [Qoder CN CLI](https://docs.qoder.cn/cli/usage)，在 `qoder-cn` 里执行 `/login`，用 `/usage` 核对账号额度。国际版和仅登录 IDE 的情况未验证。

首次安装时在 PowerShell 运行以下命令。已有本地版本请先看下一节。

```powershell
orca plugin install 751822306/USTC-Orca-Usage-Monitor@v0.3.0 --json
```

出现 `approval_required` 属正常流程。核对 GitHub 仓库、版本、发布者 `751822306`、`trusted-worker` 和空的 `capabilities`，确认接受下文的主机访问范围后，运行本次返回的带 `--approve` 命令。也可在 Orca 插件页通过 GitHub 仓库地址安装。每种来源只选一种。

## 升级、迁移与卸载

| 当前来源 | 操作 |
| --- | --- |
| GitHub 版本标签或社区目录 | `orca plugin update 751822306.cn-usage-monitor --json`。目录安装取该目录提供的兼容版本。 |
| 0.2.0 本地文件夹 | 在原目录核对 `git status` 和 `git remote -v`，工作区干净且来源正确时运行 `git pull --ff-only`，再运行 `orca plugin update local.cn-usage-monitor --json`。保留原目录，不另装 GitHub 版。 |
| 开发目录 | 继续使用原目录，或先在开发目录设置里移除该项，再改用正式版。 |

`orca plugin list --json` 可查当前标识。清单使用 Orca 的来源推导机制，GitHub 发布方是仓库所有者，本地文件夹仍为 `local`。切换来源时先卸载旧副本，确认状态栏只剩一项。卸载用 `orca plugin uninstall local.cn-usage-monitor --json` 或 `orca plugin uninstall 751822306.cn-usage-monitor --json`，仅对当前安装的标识执行。Orca 会删除该标识下的插件数据，两个客户端的登录仍由各自管理。此插件没有需复制的持久设置。

## 如何读数

校方[用量快照约每分钟同步一次](https://tokenworks.ustc.edu.cn/releases/0.3.2.html)，与网关的实时计数可能有差异。请求因额度不足被拒时，以网关提示为准。金额沿用平台数值，不推断币种。

当前源码在同一授权下比较平台快照时间，空窗口列表也参与比较。若收到更早的快照，插件暂时隐藏预算和限流信息，显示下次尝试时间。相同时间的更新仍可生效。缺少时间或时间超前的快照沿用原有显示方式，不作为后续比较基准。

若 [Qoder CN 明确报告账号可用额度耗尽](https://docs.qoder.cn/cli/sdk/cost-usage)，即使共享包还有余额，当前源码也会隐藏各包的可用余额，保留已用量、总额和比例。账号恢复后再显示可用余额。

- **校方预算**　按返回的时间窗动态显示已用、上限、余额和重置时间。相同时长且上限、重置时间相容的记录合并，采用较保守的余额。不同上限或相互冲突的重置时间分列。多个窗口可能同时计入同一笔消费，不能相加或直接换算成 token。状态栏通常显示已知余额最小档位的已用比例，部分档位待更新时显示「同步中」。
- **何时复查**　若多档同时用尽，第一档重置后仍可能受其他档位限制。侧栏保留每档时间，建议在已用尽档位中最晚的重置点之后复查。时间不全时会说明，缓存读数不预测恢复。实际可用情况以网关为准。
- **限流与未知值**　RPM 为每分钟请求数，TPM 为每分钟 token 数，另列并发上限。明确不限时显示「不限」，缺失或未知显示横线。用量为零、未知、已超支分别展示。平台明确返回空窗口时清除旧档位。重置时间无效或已过时等待新快照，未知比例不画进度条。
- **Qoder CN Credits**　套餐、加购、组织共享和专属包分别展示。状态栏保留套餐读数，优先列出有余额的可用资源包。组织包已空时可显示加购包或专属包。只有余额时以「余」标明。组织额度由成员共享，只有账号返回 `isQuotaExceeded: true` 才提示账号耗尽。资源包可能有独立到期日，无法确认共享包可用性时会单独标注。不会用会话 token 或 Credits 反推账号额度。
- **有效期待核验**　到期时间损坏时，保留该项已用量和总额，暂停显示可用余额，请刷新核对。缺少日期的旧数据仍可读取。套餐同时有两项有效期限时按较早的一项判断，独立资源包只看自己的期限。

![浅色面板中的重置、限流缓存和单路登录提示](assets/light.png)

## 刷新与排障

默认每分钟刷新，可选 3、5、10 分钟，插件重启恢复默认。两路独立请求，重叠查询合并。学校有效结果在内存中至少复用 60 秒，手动刷新也遵守缓存和服务端等待时间，期间仍可刷新 Qoder CN。侧栏显示校方平台快照与本轮本机检查完成时间的差值，随查询更新。

| 表现 | 处理 |
| --- | --- |
| 学校繁忙、网络错误或超时 | 有上次有效读数时标明缓存。按本地退避和 `Retry-After` 的较长者重试，等待 5 秒至 10 分钟。到重置点清空旧金额，待同步时最快一分钟后重查。 |
| 待登录、已停用或数据缺失 | 分别在词元工坊和 `qoder-cn` 确认登录及权限，再刷新。检查到校方登录文件变更、失效或凭据停用后丢弃旧缓存。单路失败时另一路仍可用。 |
| 词元工坊已打开，仍显示授权过期或待就绪 | 点词元工坊左下角账户，查看[剩余用量](https://tokenworks.ustc.edu.cn/guide/)，再回侧栏刷新。仅在客户端提示时登录。插件每 30 秒复查本地授权状态，等待期间不会向学校发送用量请求。 |
| 刷新途中重置或到期 | 侧栏和状态栏同步撤下已重置档位的旧用量，已到期资源包标为不可用。其他有效档位和资源包仍可查看。 |
| 无法连接插件 | 侧栏隐藏旧余额和复查建议，保留上次查询时间。点击「刷新」重试，仍无法连接时重启插件。 |
| 找不到 CLI 或协议不兼容 | 检查下方默认路径，更新 Qoder CN CLI。可用 `/usage` 或[官网](https://qoder.cn/)的 Settings → Usage 核对。 |
| 点击无响应或出现两份 | 先打开本地工作区，确认 Orca CLI 可用。检查安装标识和开发目录，保留一个来源，也可直接打开右侧栏。 |

## 访问范围和隐私

`trusted-worker` 在独立进程中以当前用户权限执行本地代码。`capabilities: []` 表示未额外申请 Orca 主机 API 能力，仍可访问操作系统。请先审阅源码。

| 用途 | 实际访问 |
| --- | --- |
| 校方用量 | 读取 `%APPDATA%\tokenworks-desktop-harness\.credentials.yaml` 的文件属性和内容，只解析 `DSH_OIDC_USTC_SESSION`。用有效会话的访问令牌向固定的 [id.ustc.edu.cn 用量接口](https://id.ustc.edu.cn/ai/api/v1/usage) 发起 HTTPS GET，拒绝重定向。不续签、不改写登录文件、不查询模型密钥。 |
| 校方版本提示 | 启动及约每小时从当前用户安装登记读取词元工坊版本。独立匿名读取[校方公告](https://tokenworks.ustc.edu.cn/releases/)，成功缓存约 24 小时，失败约一小时后重查。仅比较日期有效、链接与标题一致的正式版。公告可能早于 Windows 稳定版推送。侧栏只提示版本差异，实际推送和升级请在词元工坊内确认。插件不下载安装包。 |
| Qoder CN | 在 `%USERPROFILE%\.qoder-cn` 下运行 `bin\qoderclicn\qoderclicn.exe --sdk`，传入筛选后的环境变量，仅初始化、查询账号用量并退出。客户端自行处理登录、代理、网络和本地状态，具体外联主机由其版本与配置决定。插件不直接向 Qoder 发送 HTTP 请求。 |
| 状态栏与侧栏 | 通过 `statusBar.update` 更新自身状态栏。点击时调用本机 Orca CLI 打开 `usage` 面板，仅在未找到 GitHub 标识时尝试本地标识。 |
| 桌面按钮 | 仅接受本插件侧栏的两个固定目标。用系统 Windows PowerShell 读取当前用户的安装登记，在固定磁盘上核验路径、产品、版本和 Authenticode 签名，直接无参数启动桌面程序。支持词元工坊正式版与按版本目录安装的 Qoder CN。无法验证时可从开始菜单打开，网页不会自动打开。 |

插件只在内存保留筛选后的用量、状态和版本信息，关闭后台进程即清除。无跟踪、分析上报、用量文件或凭据日志。Orca 和外部客户端各自的状态与日志按其自身规则保留。插件不采集会话、工作区或提示词，不发起模型请求、不重置额度、不用券、不回退至个人密钥或私人计费。反馈问题请勿附带真实用量、身份、凭据或完整日志。

## 授权恢复与版本

插件在两次轮询之间约每 30 秒检查本地授权文件属性。授权变化时丢弃旧读数，在服务端允许后自动查询一次，与手动刷新合并。无变化时不会提前查询额度。插件不续签。词元工坊 [0.3.4](https://tokenworks.ustc.edu.cn/releases/0.3.4.html) 修复的是模型网关密钥 401。侧栏单独区分请求前的本地过期、用量接口 401、403 和协议升级要求 426。其他异常不推断登录状态。

侧栏「自动刷新」下显示插件版本与 12 位构建标识，方便比对同版修复。标识按固定顺序摘要清单和运行源码，排除标识本身、测试、场景和生成的宿主声明。发布版本仍由清单决定。

## 维护者本机更新

仅供已审阅的 Windows 本地路径安装 `local.cn-usage-monitor` 使用。插件不会调用此工具。使用本机 Node 24、标准路径 Git 和已登录的 GitHub CLI、签名 Orca CLI，以及已存在且仅当前用户可访问、禁用继承的 `%LOCALAPPDATA%\cn-usage-monitor-backups`。当前审阅范围为 v0.3.0 清单、单一工作树、无持久插件数据和无发布活动。运行前暂停本项目其他写入，保持 Orca 运行。

1. 提交前运行 `node maintenance/update.mjs --print-build`。运行源码变更时将结果填入 `src/build.ts` 的唯一常量。逐文件审阅、检查忽略项、脱敏、严格类型检查并运行下方验证和 `node --test maintenance/transaction.test.mjs`。生成类型请在隔离目录完成。
2. 正常推送后核对 GitHub main。按审阅记录填入四个完整小写摘要，勿盲目信任现场读数。`$previous` 是原件对应的已核实提交，`$installed` 是原件的 Orca 内容哈希，`$commit` 是新提交，`$candidate` 是测试过的 `orca plugin inspect . --json` 的 `result.contentHash`。无变更时可分别使用相同值。

```powershell
$review = @('--previous', $previous, '--installed', $installed, '--commit', $commit, '--candidate', $candidate, '--reviewed-tested-redacted')
node maintenance/update.mjs @review
if ($LASTEXITCODE -eq 0) { node maintenance/update.mjs @review --apply }
```

3. 默认仅核验。`--apply` 复查来源、权限、安装记录、工作树、远端和测试后，私下备份原副本与该插件登记摘要，调用 Orca 单插件更新。复跑同一命令应显示 `unchanged`。工具复查运行状态、实际内容及合成面板，已打开的旧页如未换新，请收起并重开用量侧栏。重载会恢复默认刷新间隔。
4. 更新后健康检查失败且现场仍匹配时，工具仅临时替换已核验的差异文件，用同一 Orca 命令重新复制原版，再复原工作树并复查。不会获取远端代码、编辑宿主锁或批准权限。出现并发、审批、定制、备份不符或中断时停止，保留备份和可能的 `.git/usage-recovery-*`。先逐文件核对备份中的 `installed`、`plan.json` 及现场，再由维护者在原登记目录重现已审阅构建并核对哈希，使用 `orca plugin update local.cn-usage-monitor --environment local --json`，复核运行与面板后恢复源码。不要直接覆盖安装目录或锁文件。

## 依据和验证

对照词元工坊 0.3.3 的用量解析行为，以及校方的[分档说明](https://tokenworks.ustc.edu.cn/releases/0.2.103.html)、[快照缓存](https://tokenworks.ustc.edu.cn/releases/0.2.108.html)和[故障重试](https://tokenworks.ustc.edu.cn/releases/0.3.1.html)。Qoder CN 采用与 `@qodercn-ai/qodercn-agent-sdk` 1.0.63 兼容的 daemon v2 消息，参考[账号额度](https://docs.qoder.cn/cli/sdk/cost-usage)、[本机登录](https://docs.qoder.cn/cli/sdk/authentication)和 [Credits 规则](https://docs.qoder.cn/product-overview/credits)。上游接口和本地路径可能变化。

在干净副本运行以下命令。测试和面板场景使用合成数据。类型检查需先在开发环境提供 TypeScript 和 `@types/node`，生成的类型和依赖不随插件发布。

```powershell
orca plugin validate . --json
orca plugin inspect . --json
orca plugin test . --json
orca plugin check . --json
orca plugin types . --json
tsc -p .
```

预览取自 [panel.check.ts](src/panel.check.ts) 的固定场景。可在隐藏或最小化的 Orca 桌面窗口上运行 `orca plugin shot . --scenario personal --theme dark --width 410 --json`。深色图搭配 `packageAvailable`，浅色图使用 `partial` 和 `cached`。发布图将 `orca/testing` 的 `mount` 和 `view.tree()` 输出交给 Orca 1.4.323 的 `PluginDeclarativeView` 与配套样式渲染，再并排排版。左侧展示 `statusItem` 返回的文本，外框和图标为原创示意。客户端、产品名称及其商标归各自所有。
