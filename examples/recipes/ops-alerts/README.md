# 线上告警排查

演练用 `cyclepilot emit ops.alert --subject api --summary "响应耗时上升"`。执行器默认只读。`node examples/recipes/ops-alerts/restart.ts --sample` 仅展示安全模式。实际接入时由维护者设定私有 `CYCLEPILOT_RESTART_POLICY` 文件，内含固定的 `restart` 和 `verify` 两个参数数组。维护者确认工单和目标后，可将本轮资料 JSON 文件名传给脚本。脚本不自行提升权限。

## 准备规则

从项目根目录执行下方命令。将最后的 `.` 换成希望处理的工作目录。输出是待检查的规则草稿，不会修改当前配置。

```sh
node examples/recipes/prepare.ts ops-alerts .
```

按[场景接入说明](../README.md)完成校验与启用。任务边界见 [SKILL.md](./SKILL.md)。
