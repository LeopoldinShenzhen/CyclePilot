# 网页任务交接

本模板需要可用的 Claude、Codex 与已授权的网页连接。先把私有 `browser.json` 中的 HTTPS 地址及域名白名单配置好，并将 `CYCLEPILOT_BROWSER` 指向该文件。运行 `node examples/recipes/browser-handoff/handoff.ts` 仅生成回执，不访问网页。启用规则后执行 `cyclepilot emit browser.plan --summary "核对页面标题"`。

## 准备规则

从项目根目录执行下方命令。将最后的 `.` 换成希望处理的工作目录。输出是待检查的规则草稿，不会修改当前配置。

```sh
node examples/recipes/prepare.ts browser-handoff .
```

按[场景接入说明](../README.md)完成校验与启用。任务边界见 [SKILL.md](./SKILL.md)。

## 直接交接已有浏览器

将私有配置的 `command` 改为已授权、具备浏览器连接的程序参数数组。可用 `node handoff.ts browser.json` 启动，随后用 `node handoff.ts browser.json --resume 会话编号` 续办。脚本将同一份核实清单作为完整参数交给程序，并沿用程序的输出与退出状态。填入的入口必须自行支持此参数约定。脚本不会安装浏览器驱动或获取登录信息。

事件 `browser.verify` 可由主任务按同一配置直接调用入口。请先把私有 `browser.json` 放在目标工作目录中。收到凭据或验证码请求时，请本人在浏览器里完成验证。
