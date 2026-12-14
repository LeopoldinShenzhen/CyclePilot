# CyclePilot

**让命令行 Agent 在后台接收事件、执行任务，在需要你决定时暂停。** 回答卡片后，CyclePilot 会把决定交回执行端。等待期间，当前 Agent 进程已经退出。

[English](README.en.md) · [安装与更新](INSTALL.md) · [场景库](examples/recipes/README.md) · [插件开发](docs/plugins.md) · [通信协议](docs/protocol.md) · [安全边界](SECURITY.md)

![CyclePilot 的事件、执行和回答路径](docs/architecture.svg)

## 获取项目

支持 Windows、macOS 和 Linux。准备 Node.js 24 和 Git，在终端运行以下命令。也可以下载 [ZIP 源码包](https://github.com/LeopoldinShenzhen/CyclePilot/archive/refs/heads/main.zip) 并解压。

```sh
git clone https://github.com/LeopoldinShenzhen/CyclePilot.git
cd CyclePilot
```

## 三分钟离线试跑

准备 Node.js 24 或更高版本。推荐使用更新到最新补丁的 Node.js 24。演示无需 npm 安装、模型账户或联网。在解压后的项目根目录打开第一个终端。

```sh
node bin/cyclepilot.ts init --agent demo --no-service
node bin/cyclepilot.ts up
```

保持服务运行，在同一目录打开第二个终端。

```sh
node bin/cyclepilot.ts try
```

看到颜色选项后输入 `2` 并回车。成功时会显示“你选了绿色，试跑通过。” 如果暂时不想选择，直接回车，稍后运行以下命令。将 `1` 换成实际卡片编号。

```sh
node bin/cyclepilot.ts answer 1 2
node bin/cyclepilot.ts status
node bin/cyclepilot.ts runs
```

在第一个终端按 Ctrl+C 停止本次服务。再次执行 `up` 即可继续，初始化只需做一次。默认监听 `127.0.0.1:3350`，数据放在 `~/.cyclepilot`。若已经初始化过，可按[隔离试用](INSTALL.md#隔离试用)指定一个新目录。Node 可能显示 SQLite 实验性功能提示。

## 从演示切换到真实任务

完整安装后可直接使用 `cyclepilot`。源码运行时，把命令中的 `cyclepilot` 换成 `node bin/cyclepilot.ts`。已构建的目录使用 `node dist/bin/cyclepilot.js`。

在本机安装并登录需要的 CLI。新环境可以直接用 `cyclepilot init --agent codex` 或 `cyclepilot init --agent claude` 初始化。已经试跑过的环境可保留演示规则，在 `~/.cyclepilot/rules.json` 的 `agents` 新增一项。

```json
"notes": { "worker": "local", "use": "codex", "access": "read" }
```

确保用户目录下存在 `notes` 文件夹，在 `rules` 数组中追加以下对象。这里以每个工作日早上九点整理笔记为例。

```json
{
  "name": "工作日摘要",
  "when": { "cron": "0 9 * * 1-5" },
  "to": "notes",
  "cwd": "~/notes",
  "prompt": "阅读昨天的工作记录，用三句话归纳进展，标出一个需要确认的问题。不要修改文件。",
  "tell": "always"
}
```

```sh
cyclepilot check
cyclepilot rules explain
cyclepilot run 工作日摘要
cyclepilot status
```

规则保存后会自动重载。配置无效时，服务沿用上次有效版本并发出提醒。时区默认跟随本机，可将顶层 `timezone` 设为 `Asia/Shanghai`。演示环境默认关闭桌面弹窗，如需开启，把 `config.json` 中的 `channels.desktop.silent` 改为 `false`，重启中台。真实 Agent 会使用本机账号的额度。

## 选用合适的入口

| 想做的事 | 操作 |
| --- | --- |
| 检查工作节点和通道 | `cyclepilot doctor`、`cyclepilot status --json` |
| 预演一条事件 | `cyclepilot emit demo.start --dry-run` |
| 发送带去重编号的事件 | `cyclepilot emit demo.start --id example-001` |
| 回答或关闭卡片 | `cyclepilot answer 1 2`、`cyclepilot resolve 1 "已核实"` |
| 查一轮任务的原因和结果 | `cyclepilot runs`、`cyclepilot why 1` |
| 看重复唤醒和用量 | `cyclepilot wakeups --limit 100` |
| 暂停、恢复或补跑 | `cyclepilot pause demo`、`cyclepilot resume demo`，按返回的时间运行 `replay` |
| 停止某一轮 | `cyclepilot stop 1` |
| 备份和恢复 | `cyclepilot backup`，停止中台后执行 `cyclepilot restore 备份目录` |
| 在工具客户端使用 | `cyclepilot mcp`，通过标准输入输出连接 |
| 查看完整参数 | `cyclepilot help` 或 `cyclepilot help emit` |

## 工作原理

1. HTTP、Webhook 和定时规则向 Hub 提交事件。相同来源的同一编号只接收一次。已在排队的相同事项可以合并。
2. Worker 主动领取任务。规则决定工作目录、执行器和并发上限。外部正文单独保存在资料文件中。
3. Agent 返回摘要和可选的 `cyclepilot` 回执。系统可以提问、通知、结案、预约复查或派发受限的后续事件。事件链超过八跳停止派发。
4. 回执和状态变更在同一笔 SQLite 事务中提交。确认丢失时可以重复提交。账本支持重建索引，已发生的外部操作仍需要业务侧保证幂等。

## 出现异常时如何排查

- 用 `cyclepilot why 12` 追踪第 12 轮。时间线显示触发事件、每次尝试所用的规则版本、会话、卡片回答和续办编号。加 `--json` 可读原始记录。用 `cyclepilot status --json` 查看规则、执行器、当天和最近七天的用量。当天从规则指定时区的午夜算起。
- 普通失败会在 5 分钟后重试，间隔逐次翻倍，最长一小时。连续三次失败且没有需要处理的通知时，系统会发出提醒。十次失败后停止自动重试。用 `cyclepilot run 规则名` 可以提前再试。
- 整个 Worker 离线时，系统保留已领取任务，有任务等待超过十分钟会提醒。Worker 仍在线但五分钟未再报告某一轮时，该轮转为 `unknown`，原会话暂不复用，迟到的结果仍可接收。
- 自定义 `command` 程序自行管理权限、用量和会话。ACP 恢复会话需要对端支持 `session/load` 或 `session/resume`，权限选择只适用于对端主动询问的操作。使用前请检查程序自身的授权范围。

## 模块和扩展

| 目录 | 职责 |
| --- | --- |
| `kernel/` | 调度、卡片、限额、Cron、事件账本和状态查询 |
| `host/` | HTTP、后台服务、时钟、规则重载、插件加载 |
| `worker/` | 领取与心跳、进程管理、会话接续、回执修复、用量 |
| `protocol/` | JSON Schema、校验、事件和任务客户端 |
| `plugins/` | Codex、Claude Code、ACP、DeepSeek Harness、ZCode、通用命令、GitHub、GitLab、飞书、桌面及消息 Webhook |
| `cli/`、`bin/` | 终端、MCP、安装、备份与诊断 |
| `tests/`、`sim/` | 自动化测试、故障模拟、崩溃恢复 |

- [八套场景](examples/recipes/README.md)覆盖每日早报、Issue 跟进、运维告警、用户反馈、网站巡检、飞书摘要、收件箱分诊和浏览器协作。另有[每周整理](examples/skills/weekly-sweep/SKILL.md)。
- [PR 交付](plugins/delivery/README.md)包括代码审查、等待 CI、串行合并、部署与线上版本核验。此插件能操作真实仓库，需单独配置。
- [操作手册](skills/cyclepilot/SKILL.md)说明多机、消息通道、凭据和日常维护。交互入口包括 CLI、通知卡片、回答网页和 MCP。
- 飞书周报和收件箱可将 `CYCLEPILOT_BRIEF_SOURCES` 与 `CYCLEPILOT_INBOX_SOURCES` 指向各自的私有配置。采集完成后再派发整理任务，私有快照请放在仓库以外。

## 开发和验证

```sh
npm ci --ignore-scripts
npm run typecheck
npm run build
npm test
npm run test:sim
npm run test:deep
npm run benchmark
```

构建输出位于 `dist/`。应用运行时仅依赖 Node.js 内置模块，插件可按需调用本机程序。开发依赖由锁文件固定。[贡献说明](CONTRIBUTING.md)列出测试约定和验证范围。

[MIT 许可证](LICENSE)
