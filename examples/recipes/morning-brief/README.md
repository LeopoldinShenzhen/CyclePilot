# 每日早报

先在笔记根目录创建 `notes/` 并放入一份当天的笔记。默认每天 08:00 运行。可用 `cyclepilot run morning-brief` 立即验证，并检查工作区中的 `briefs/`。

## 准备规则

从项目根目录执行下方命令。将最后的 `.` 换成希望处理的工作目录。输出是待检查的规则草稿，不会修改当前配置。

```sh
node examples/recipes/prepare.ts morning-brief .
```

按[场景接入说明](../README.md)完成校验与启用。任务边界见 [SKILL.md](./SKILL.md)。
