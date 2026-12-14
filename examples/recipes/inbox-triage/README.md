# 收件箱分诊

默认每天 08:00 启动。执行 `node examples/recipes/inbox-triage/collect.ts` 查看离线示例。将 `CYCLEPILOT_INBOX_SOURCES` 指向私有配置，每个来源提供 `file` 或返回 JSON 的只读 `command` 参数数组。数据格式见 `sources.json`，真实来源按当前时间过滤。

## 准备规则

从项目根目录执行下方命令。将最后的 `.` 换成希望处理的工作目录。输出是待检查的规则草稿，不会修改当前配置。

```sh
node examples/recipes/prepare.ts inbox-triage .
```

按[场景接入说明](../README.md)完成校验与启用。任务边界见 [SKILL.md](./SKILL.md)。
## 私有数据采集

生成的两条规则串行运行。采集成功后以仅本人可读权限写入 `inbox-input.json`，再发送 `inbox.ready`，正文只存本机。登录失效时可在卡片上继续或跳过本期。资料版本不符时停止整理。请在个人私有目录运行，确保实际读取范围符合授权。

设置 `CYCLEPILOT_INBOX_SOURCES` 为私有 JSON 配置文件路径后，除文件输入外，也可直接调用已登录的 `lark-cli`。填写 folderId、onlyUnread、lookbackHours、maxMessages（1 至 400）、bodyChars 和 skipSenders 邮箱数组。先按[邮件列表](https://github.com/larksuite/cli/blob/main/skills/lark-mail/references/lark-mail-triage.md)分页挑选，再批量读取[纯文本正文](https://github.com/larksuite/cli/blob/main/skills/lark-mail/references/lark-mail-messages.md)。scanned.complete 为 false 时仍有邮件未查阅。
