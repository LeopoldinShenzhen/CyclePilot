# 网站巡检

在私有配置中填写 `url`、`status` 和 `contains`，让工作节点的 `CYCLEPILOT_SITE` 指向文件，格式见 `site.json`。每五分钟执行一次，默认检查示例域名，20 秒超时，最多 2 MB，不跟随跳转。通过中台待处理卡片确定故障是否持续，故障恢复后关闭原卡片并发送 site.recovered 事件。不要提前关闭仍待处理的告警。

用 `node examples/recipes/website-watch/check.ts --sample` 生成模拟异常。演练不会联网。

## 准备规则

从项目根目录执行下方命令。将最后的 `.` 换成希望处理的工作目录。输出是待检查的规则草稿，不会修改当前配置。

```sh
node examples/recipes/prepare.ts website-watch .
```

按[场景接入说明](../README.md)完成校验与启用。任务边界见 [SKILL.md](./SKILL.md)。
