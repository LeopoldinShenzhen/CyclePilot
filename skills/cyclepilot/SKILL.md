---
name: cyclepilot
description: 配置 CyclePilot 事件、定时规则、执行器与通知，检查运行状态，处理卡片和追溯故障。
---

# CyclePilot 操作手册

## 接手已有环境

运行 `cyclepilot --version`、`cyclepilot doctor`、`cyclepilot status --json` 和 `cyclepilot rules explain`。不要把配置中的凭据复制到聊天记录。只在明确要求新建实例时执行初始化。

在给一个项目配置首条规则前，先查阅项目约定、日常脚本、现有任务和可用执行器。列出少量候选方案，写清触发条件、修改范围、是否需要外发以及验收方式。待用户选定后再写入规则。

## 编写规则

`CYCLEPILOT_HOME` 默认指向 `~/.cyclepilot`。`CYCLEPILOT_RULES` 可以覆盖规则路径。先备份，再将草稿交给 `cyclepilot check 草稿文件` 和 `cyclepilot rules explain 草稿文件`。保留所有现有来源、通道、Agent 和规则。把有效草稿写回后等中台重载，核对状态。配置文件和通道连接参数变动需要重启。

- `when` 使用 `{"cron":"0 8 * * 1-5"}` 或 `{"source":"local","types":["issue.*"]}`。`to` 指向已登记 Agent。`cwd` 是接单机上的绝对路径或以 `~/` 开头的路径。`prompt` 和 `skill` 至少提供一项。
- `group` 内共享 `parallel` 并发额度。设置 `parallel` 后按 `subject` 拆开排队。同一对象一次只运行一轮。还可设置规则或执行器的 `maxActive` 以及 `config.json` 内的 `worker.capacity`。
- `resume` 适合需要连续上下文的事项。回答和复查会尝试回到原会话。长会话可能增加用量。`fallback` 指定限额期间可用的另一项 Agent。
- `tell` 可选 `needed`、`always`、`never`。提问不被静默。使用 `emits` 显式允许后续事件的来源和类型。外部事件不得决定代理权限。
- 新 Agent 可选择 `demo`、`codex`、`claude`、`acp`、`dsh`、`zcode`、`command`、`delivery`。`command` 接受参数数组。`{prompt}` 和 `{context}` 作为参数传入，勿用外部正文构造 shell 命令。

## 通知与审批

先创建通道身份，例如 `cyclepilot key new channel team`。将密钥写入私有 `config.json` 的 `channels.team.key`，在规则文件中登记 `channels.team`，并在需要的规则中配置 `channels: ["team"]`。`defaultChannels` 是未指定通道时使用的列表。

- 桌面通知使用 `use: "desktop"`。仅想测试时可设置 `silent: true`。
- 飞书使用 `use: "feishu"`，在本机配置好 lark-cli 及机器人，`user` 为接收人的 open ID。将该 ID 放入规则通道的 `answerers`，验证机器人能发消息并接收互动事件。
- 消息 Webhook 使用 `use: "webhook"`，填写 `url` 和 `platform`。模板支持 `dingtalk`、`wecom`、`slack`、`discord`。需要回答链接时在规则通道中启用 `links: true`，并配置可访问的 `hub.publicUrl`。自定义请求体可用 `body` 中的 `{text}`。
- `cyclepilot answer 12 1` 选择卡片 12 第一项。`cyclepilot answer 12 --text "补充说明"` 输入文字。仅在已经核实问题不再需要处理时才使用 `resolve`。不得自行代用户作出需要授权的决定。

## 诊断与维护

用 `cyclepilot runs` 找到轮次，再用 `cyclepilot why 轮次 --json` 查看事实。`wakeups` 可显示唤醒原因与已报告的费用。暂停会保留已排队的任务，恢复不会自动补跑跳过的事件。核对跳过清单后使用 `replay`。判断是否需要手动补跑前，先核实上一轮是否已经产生业务效果。

`cyclepilot key list` 列出身份，`cyclepilot key remove worker studio` 撤销指定身份。跨机器部署、更新和恢复见 [安装说明](../../INSTALL.md)。MCP 客户端的命令为 `cyclepilot`，参数为 `["mcp"]`，采用 stdio。不要把管理端身份授予工作进程。

接入 GitHub、GitLab 等来源及自定义插件时按[插件手册](../../docs/plugins.md)配置。只有在用户明确希望自动交付且目标仓库已核实后才启用[交付插件](../../plugins/delivery/README.md)。
