# CyclePilot 场景库

每个场景包含规则、任务说明和使用步骤。生成器会把资源路径改为绝对路径，方便将工作资料放在项目之外。

| 场景 | 目的 |
| --- | --- |
| [每日早报](./morning-brief/README.md) | 读取指定工作区最近一天的笔记和 Git 变更，生成一份有证据的晨间摘要。 |
| [跟进 GitHub Issue](./github-issues/README.md) | 根据已授权的仓库和 Issue，定位问题、准备本地修复与自测记录。 |
| [线上告警排查](./ops-alerts/README.md) | 从告警和本地证据定位异常，只有在批准后才处理重启。 |
| [用户反馈处理](./feedback/README.md) | 按反馈编号核实当前进展，准备修复、验证结果以及回复草稿。 |
| [网站巡检](./website-watch/README.md) | 仅在站点状态变化时处理故障与恢复。 |
| [飞书周报与业务摘要](./feishu-brief/README.md) | 汇总已授权的周报和业务数据，留存本地明细。 |
| [收件箱分诊](./inbox-triage/README.md) | 整理过去 24 小时的未读邮件，在本地准备处理清单和必要的回复草稿。 |
| [网页任务交接](./browser-handoff/README.md) | 由 Claude 提交网页核对请求，交给已配置浏览器连接的 Codex 处理。 |

## 使用方法

1. 在执行端检查命令行 Agent 与所有数据源的登录状态，确认模型开销、工作区和通知范围。示例工作节点名为 `local`，时区为 `Asia/Shanghai`。
2. 运行 `node examples/recipes/prepare.ts 场景名 工作目录`。将输出另存为 UTF-8 的 JSON 文件，避免覆盖原来的规则。
3. 用 `cyclepilot check 草稿路径` 和 `cyclepilot rules explain 草稿路径` 核对触发方式、接单节点和通知。合并时按名称整合 sources、agents 和 channels，把需要的规则追加到 rules 数组。不同场景的 scanner 可能不同，合并时需分别命名并同步修改 to。
4. 备份个人规则后再替换。中台会重载规则。手动触发可用 `cyclepilot run 规则名`，预演事件可用 `cyclepilot emit 事件类型 --dry-run`。

默认只启用桌面通道。如需飞书，先在私人配置中加入本人的飞书通道，并在规则的 channels 映射中登记相同标识和允许回答的本人账号。将需要的规则的 channels 列表设置成该标识。仅在确认目标是本人私聊后启用。

脚本输入配置只接受自己维护的可信文件。外部正文不得用于拼接命令，凭据和真实业务记录应保存在仓库之外。任务说明文件的路径应当可由目标 Agent 读取。多机使用时请在工作节点生成路径。
