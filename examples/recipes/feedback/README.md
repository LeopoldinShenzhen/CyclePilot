# 用户反馈处理

演示数据见 `event.json`。可运行 `cyclepilot emit feedback.created --id feedback-021 --subject ticket-021 --summary "提交表单时出现重复记录"`。如已配置飞书本人私聊，按上级说明将通知改为飞书。

## 准备规则

从项目根目录执行下方命令。将最后的 `.` 换成希望处理的工作目录。输出是待检查的规则草稿，不会修改当前配置。

```sh
node examples/recipes/prepare.ts feedback .
```

按[场景接入说明](../README.md)完成校验与启用。任务边界见 [SKILL.md](./SKILL.md)。

外部系统用独立的 `feedback` 来源密钥。新增与追问分别提交 `feedback.new`、`feedback.followup`。同一工单保持 subject 一致，每次变更使用新的唯一 id，重试保持相同 id。最多同时处理三项反馈。获批后的回复或状态回写应核实已有结果，仅补充未完成步骤。
