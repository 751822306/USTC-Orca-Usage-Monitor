# 更新记录 · Changelog

## 0.3.0 · 2026-12-26

- 状态栏兼容 GitHub 和本地目录两种标识。原目录可继续使用 `local.cn-usage-monitor`，无需重复安装。
- 侧栏分列动态预算和 Qoder CN 共享额度。修复重置后的等待、快照陈旧、取整掩盖余额和过期资源包误报。校方正式版提示仅比较版本号。
- 新增原创图片、MIT 许可、双语说明、合成数据场景及回归测试。面板检查不再默认查询真实服务。权限声明保持不变。

- The status command supports GitHub and folder identities. Existing local copies keep `local.cn-usage-monitor`.
- More compact budget and Credits cards distinguish stale snapshots, pending resets, partial quotas and unavailable packages. Rounded boundary percentages preserve small amounts. The TokenWorks update hint only compares versions.
- Original artwork, MIT licensing, bilingual instructions and synthetic checks. Panel checks no longer query live services by default. No additional permissions.

## 0.2.0 · 2026-12-26

[初始提交 · Initial commit](https://github.com/751822306/USTC-Orca-Usage-Monitor/commit/724b025ad0e3c2418897de235bbf695940377d94)

- 独立状态栏和侧栏、校方平台快照与退避重试、Qoder CN 账号额度。
- Initial status bar and sidebar with USTC snapshots, retry backoff and Qoder CN account usage.
