# 跟进 GitHub Issue

工作目录应为已关联 GitHub 远端的本地仓库，需事先登录 `gh`。每五分钟查询最近 100 个开放 Issue。首次启用会处理列表中已有的 Issue，后续按仓库与编号去重。所有修改串行执行以保护同一工作树。

用 `node examples/recipes/github-issues/watch.ts --sample` 离线查看回执。确认范围后再启用定时规则。

## 准备规则

从项目根目录执行下方命令。将最后的 `.` 换成希望处理的工作目录。输出是待检查的规则草稿，不会修改当前配置。

```sh
node examples/recipes/prepare.ts github-issues .
```

按[场景接入说明](../README.md)完成校验与启用。任务边界见 [SKILL.md](./SKILL.md)。

可在扫描器的 command 数组后依次添加 `组织/仓库` 和 `created:>=2026-12-01T00:00:00+08:00` 两个参数，用实际启用日期限制首次处理范围。
