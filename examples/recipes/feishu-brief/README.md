# 飞书周报与业务摘要

默认周日 18:00 运行。先执行 `node examples/recipes/feishu-brief/collect.ts` 查看演示输入。私有配置使用 `sources` 数组，每项指定 `label` 和 `file`（本地 JSON 路径）或 `command`（本人已授权、仅读取并输出 JSON 的飞书工具参数数组）。把文件路径设为 `CYCLEPILOT_BRIEF_SOURCES`，确认数据范围后再启用本人私聊。

## 准备规则

从项目根目录执行下方命令。将最后的 `.` 换成希望处理的工作目录。输出是待检查的规则草稿，不会修改当前配置。

```sh
node examples/recipes/prepare.ts feishu-brief .
```

按[场景接入说明](../README.md)完成校验与启用。任务边界见 [SKILL.md](./SKILL.md)。
## 私有数据采集

生成的两条规则串行运行。采集成功后以仅本人可读权限写入 `weekly-input.json`，再发送 `brief.ready`，正文只存本机。登录失效时可在卡片上继续或跳过本期。资料版本不符时停止整理。请在个人私有目录运行，确保实际读取范围符合授权。

设置 `CYCLEPILOT_BRIEF_SOURCES` 为私有 JSON 配置文件路径后，除文件输入外，也可直接调用已登录的 `lark-cli`。按[查询汇报任务](https://open.feishu.cn/document/server-docs/report-v1/task/query.md)配置 reportRule、reportUsers 人员标识数组与 tables 数组。每张表填写 name、baseToken、tableId、fields 和 url。表格以 JSON 分页方式读取，须支持 has_more 字段。若接口仅支持应用权限，请使用已有授权的只读导出文件，不会自动改用机器人身份。
