# USTC 中国科学技术大学词元计划与 Qoder CN 用量插件（Orca，非官方）

本项目为个人维护的非官方插件，与中国科学技术大学、Qoder 和 Orca 均无隶属关系。在 Windows 版 Orca 中点击状态栏或执行「查看词元计划与 Qoder CN 用量」打开侧栏，可查看分档余额、重置时间和限速。时间均为北京时间。

## 安装

1. 使用 Orca 1.4.248 或更高版本，启用插件系统。按需在词元工坊和 Qoder CN CLI 登录。
2. 用有仓库读取权限的账号在 PowerShell 运行以下命令。请从本地目录安装，以保留状态栏命令使用的 `local.cn-usage-monitor` 标识。首次安装时核对来源和后台进程权限，按 Orca 提示完成审批。

```powershell
git clone https://github.com/751822306/USTC-Orca-Usage-Monitor.git
Set-Location USTC-Orca-Usage-Monitor
orca plugin validate . --json
orca plugin install . --json
```

更新时在原目录运行 `git pull --ff-only`，再运行 `orca plugin update local.cn-usage-monitor --json`。插件无需构建。

## 校方同步

- **用量**沿用词元工坊当前登录会话，只向固定的校方地址 `https://id.ustc.edu.cn/ai/api/v1/usage` 发送只读请求。按返回数据识别预算窗口、上限、已用量、剩余量、重置时间、RPM、TPM 与并发限制。上限和重置时间相容的同一档取较小余额。缺失与零值分开显示，限速项按校方约定区分未知与不限。
- **刷新**默认为每分钟一次，可选 3、5 或 10 分钟，重启后恢复默认。有效结果在内存中复用 60 秒，手动刷新也遵守缓存期。平台快照取自校方返回的时间，本机查询时间单列。失败时标记上次有效读数并按 `Retry-After` 与本地退避中较长者重试，等待范围为 5 秒至 10 分钟。重置后不沿用过期金额，检测到登录文件变更或登录失效时清除旧缓存。
- **客户端版本**从 Windows 当前用户的词元工坊安装登记中识别。启动后和持续运行期间每 24 小时匿名读取[校方正式版列表](https://tokenworks.ustc.edu.cn/releases/)，只显示版本号。网页格式变化或网络异常时显示待核验。版本查询独立于用量，不携带登录信息，不下载或安装更新。
- **依据**见校方的[平台用量说明](https://tokenworks.ustc.edu.cn/releases/0.2.103.html)、[一分钟快照说明](https://tokenworks.ustc.edu.cn/releases/0.2.108.html)与[故障重试说明](https://tokenworks.ustc.edu.cn/releases/0.3.1.html)。对照词元工坊 0.3.3 随附的用量解析器验证。客户端使用的接口未见面向第三方的稳定性承诺，后续版本可能需要适配。

## 如何看读数

- **词元计划**显示学校平台的预算数值。状态栏选取已知余额最少的一档，标明窗口时长和已用比例。面板分别列出所有有效窗口。各档可能同时计入一笔消费，请勿累加或直接换算成 token 数。学校快照约每分钟同步一次，刷新不会加快上游记账。
- **Qoder CN**以 Credits 计量。套餐、加购包、组织共享和专属资源包分别显示。状态栏优先列出套餐和可用的组织包。组织余额由成员共享。只有账号明确返回 `isQuotaExceeded` 才会标记账号已耗尽。套餐到期时间和各资源包到期时间可能不同。
- **未知值**用横线或「待更新」表示。小于 0.01% 的非零用量会显示为 `<0.01%`。单个服务失败不影响另一个服务。本机查询时间与学校快照时间分别标注。
- **登录过期**时，请打开词元工坊并确认学校账号可用，或在 `qoder-cn` 里执行 `/login`。Qoder CN 可用 `/usage` 或[官网](https://qoder.cn/)头像下的 Settings → Usage 核对。

## 读取范围

插件使用 `trusted-worker`，以当前用户权限运行，无额外 Orca 能力声明。校方请求拒绝重定向，不续签或导出凭据，不请求模型密钥或配置，不重置额度、不使用券。面板只接收筛选后的数值、状态和固定标签。用量不写入磁盘。状态栏命令通过本机 Orca CLI 打开插件面板。

Qoder CN 由本机客户端通过 SDK 模式查询，只请求套餐用量，不创建模型对话。客户端可能按正常流程更新自身状态。Qoder CN CLI 1.2.5 的 `status -o json` 只提供账号状态。插件对接 [SDK 用量查询](https://docs.qoder.cn/cli/sdk/cost-usage) 和[本机登录态](https://docs.qoder.cn/cli/sdk/authentication)，采用与 `@qodercn-ai/qodercn-agent-sdk` 1.0.63 兼容的 daemon v2 控制消息。无需安装 SDK 或导出访问令牌。底层协议可能随 CLI 更新而变化。无法取到账号额度时不会把会话消耗当成余额。可参考[官方用量面板](https://docs.qoder.cn/cli/usage)和[额度说明](https://docs.qoder.cn/product-overview/credits)。

## 验证

`orca plugin test . --json` 运行模拟测试，无需登录。`orca plugin check . --json` 校验面板，其中 `live` 场景使用当前客户端，会访问真实服务。请勿分享真实读数或检查命令的完整输出。可选类型检查需先运行 `orca plugin types . --json`，再使用 TypeScript 和 `@types/node` 运行 `tsc -p .`。
