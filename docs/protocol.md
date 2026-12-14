# CyclePilot 通信协议 v1

所有调用相对于 Hub 地址，默认 `http://127.0.0.1:3350`。请求体和响应为 UTF-8 JSON，单次请求体上限 1 MiB。除健康检查、来源签名入口和卡片回答页外，发送 `Authorization: Bearer <密钥>`。凭据按角色发放，轮次回执另有一次执行专用的 token。请求失败返回 `{"error":"说明"}` 和 HTTP 错误状态。

[数据结构](../protocol/schema.json) · [类型声明](../protocol/schema.ts) · [TypeScript 客户端](../protocol/client.ts)

## 事件与通知

| 方法及路径 | 身份 | 用途 |
| --- | --- | --- |
| `GET /healthz` | 公开 | `ok` 和当前程序版本 |
| `POST /v1/events` | source | 原子记录事件及其派发结果 |
| `GET /v1/events/{编号}` | 同一 source | 查看关联轮次、尝试次数和结论 |
| `POST /v1/in/{来源}` | 来源签名 | 向已配置的适配器提交原始 Webhook |
| `POST /v1/tell` | source 或指定 worker | 提交通告，或转交已登记外部任务的问题 |

事件范例

```json
{
  "id": "case-204-reopened",
  "type": "support.reopened",
  "subject": "case#204",
  "summary": "客户补充了复现信息",
  "detail": "详情已更新，请按工作区规定重新核实。"
}
```

`id` 和 `type` 必填。另可提供 `link`。类型以小写字母开头，后续只允许小写字母、数字及 `_.-`，对象可使用标识符字符。`summary` 和 `detail` 分别最多 200 和 4000 个字符。事件中的目录、命令、权限字段会被拒绝。Hub 返回 `event` 数字编号、`duplicate`、`routed` 和适用的 `paused`。按来源与事件 ID 去重。重试要沿用原 ID，不同事件必须换 ID。多来源合并时不向单一来源返回混合业务摘要。

`tell` 可以提交 `{"key":"weekly-5","text":"已生成周报"}`。外部任务先在 `elsewhere` 登记 `name`、`to`、`source`、`cwd` 和 `prompt` 或 `skill`，再提交 `{"task":"周报","ask":{"title":"是否继续","text":"周报已准备好，是否继续整理？","options":["继续","暂停"]}}`。回答会给目标 Agent 创建一轮。

## Worker

`GET /v1/work?claim=唯一值&running=2,3&capacity=1&wait=50` 同时报告运行中的轮次和剩余容量，每次最多领取一个任务。等待时间单位为秒，上限 60。容量为 0 时只报心跳。返回 `{"job":null,"cancel":[]}` 或一个具体 Job。收到 `cancel` 时先停止相应子进程，再提交取消结果。响应丢失时使用同一个 `claim` 重试。工作期间应定期轮询，在线 Worker 五分钟未报告特定轮次时，该轮标为 `unknown`，允许迟到回执。Worker 整体离线时，已领取的轮次仍保留，十分钟后提醒，重新连接会自动解除提醒。

`job` 提供 `run`、`attempt`、`token`、`agent`、`rule`、`askFirst`、`session` 和 `context`。请将 `context` 写入资料文件，区分事件、用户回答、已到期及未到期复查、待核对卡片和此前决定。请勿将 token 交给业务进程。

使用本次 Job 的 token 提交以下操作。

- `POST /v1/runs/{编号}/started` 上报 `session` 及可选 `link`。
- `POST /v1/runs/{编号}/result` 提交结果。相同 token 重交同一请求可以取得原确认，内容变化返回 409。不同尝试的 token 不通用。

```json
{
  "outcome": "done",
  "summary": "已完成初查，等待负责人选择",
  "session": "session-204",
  "usage": { "input": 123, "output": 35, "cached": 80 },
  "ask": [{
    "title": "下一步做什么？",
    "text": "已核对当前资料。",
    "options": ["继续核对", "留待下周"],
    "key": "review-stage"
  }]
}
```

`outcome` 可为 `done`、`nothing`、`failed`、`cancelled`。`usage.cost` 以美元计，缺失值表示未报告。失败时可提供 `error` 和带时区的 `limitedUntil`。普通失败从五分钟开始指数退避，上限为一小时，连续十次失败后停止。限额期间尝试 `fallback` 指向的备选 Agent。等待期间可继续记录事件。

成功回执支持 `ask`、`notice`、`resolve`、`later`、`events` 数组。`later` 接受 `{"key":"check","at":"2027-01-10T09:00:00+08:00","about":"核对回复"}`，或用 `{"key":"check","cancel":true}` 取消。`notice.fyi` 为真时通知创建即结案。越权结案及超出 `emits` 许可的事件会记入返回值的 `rejected`。后续事件的跳数随回答与复查传递，超过八跳后保留记录并提醒用户。

## 通道与回答网页

| 操作 | 请求体或说明 |
| --- | --- |
| `GET /v1/cards/next?wait=50` | 领取卡片或更新，返回 `card`，无任务时为空 |
| `POST /v1/cards/{编号}/delivered` | `{"version":1,"ref":"外部消息编号"}` |
| `POST /v1/cards/{编号}/failed` | `{"version":1,"error":"失败原因"}` |
| `POST /v1/cards/{编号}/answer` | `{"by":"允许的用户","ref":"外部消息编号","choice":0}` |

首次送达时 `ref` 为空，之后优先更新原消息。未确认送达的任务可在一分钟后重新领取。显式失败按退避策略重试，最多投递九次，重试窗口在一小时内结束。外部发送端应设置自己的幂等键。

互动回答须匹配 `answerers` 及已送达的消息编号。可使用 `text` 自由回答。HTTP 与 MCP 的 `choice` 从 0 开始，命令行从 1 开始。仅首次回答有效。启用 `links` 的通道可获得有效期七天的网页链接，`GET` 查看，`POST` 以表单提交。网页链接本身是凭据。

## 本人接口

| 方法及路径 | 用途 |
| --- | --- |
| `GET /v1/state` | 当前快照，含 `seq`、规则、卡片、执行器、最近轮次、用量和复查 |
| `GET /v1/runs?rule=规则&before=100` | 查询结束的轮次，下一页使用 `nextBefore` |
| `GET /v1/runs/{编号}/why` | 本轮的相关事实列表 |
| `GET /v1/stream?after=42` | SSE，接收序号大于 42 的事实，支持 `Last-Event-ID` |
| `POST /v1/runs/{编号}/cancel` | 请求停止 |
| `POST /v1/cards/{编号}/answer` | `choice` 或 `text` |
| `POST /v1/cards/{编号}/resolve` | `reason` 记录结案说明 |
| `POST /v1/rules/{规则}/pause` | 可选 `reason` 和带时区的 `until` |
| `POST /v1/rules/{规则}/resume` | 返回跳过的事件信息，不自动补跑 |
| `POST /v1/rules/{规则}/replay` | `since` 为带时区的时间，只补尚未补跑的事件 |
| `POST /v1/rules/{规则}/run` | 可选 `subject` 和 `reason` |
| `GET /v1/keys` | 查看授权身份 |
| `POST /v1/keys` | `role` 与 `name`，只返回一次明文密钥 |
| `DELETE /v1/keys/{角色}/{名称}` | 撤销身份，关闭后续访问 |

规则名称等路径参数须 URL 编码。客户端先读状态，再从 `seq` 订阅新增事实。连接中断时按最后处理的序号重新订阅。快照和日志都可能含私有数据。

## 最小联调

用 `node --test tests/protocol.test.ts` 启动隔离测试服务器，覆盖四种角色、卡片页面、请求上限及 SSE。已有专用测试中台时可运行 `cyclepilot conformance 地址 --config 私有文件`，也可用 `CYCLEPILOT_CONFORMANCE` 指定文件。配置含 `keys.source`、`keys.worker`、`keys.channel`、`keys.owner`、`eventType`、`answerer`。检查会实际领取和完成任务，请勿针对生产中台执行。

`examples/worker.sh` 和 `examples/channel.sh` 是短任务样例，依赖 POSIX shell、curl、jq。设置 `CYCLEPILOT_URL`、`CYCLEPILOT_KEY`，使用各自角色凭据。`CYCLEPILOT_ONCE=1` 只轮询一次。Worker 支持通过 `CYCLEPILOT_RECEIPT` 指定要交回的 JSON。长期运行请使用带有心跳与恢复功能的正式 Worker。

## 回执与时间线细节

- `summary`、`error`、`session`、`link` 各不超过 500 个 Unicode 码点。提问与通知须提供标题和正文，最多分别为 200 和 4000 个码点。提问提供 2 至 5 个选项，每项最多 200 个码点。
- 一次回执允许 5 项 `ask`、10 项 `notice`、50 项 `resolve`、10 项 `later` 和 100 项 `events`。失败时仅通知会生效，其余操作列入 `rejected`。重复提交相同的回执返回 `duplicate: true` 和首次的拒绝清单。改变已确认的回执会得到 HTTP 409。
- 复查用 `{"key":"review","at":"2027-03-01T09:00:00+08:00","about":"确认结果"}`，取消用 `{"key":"review","cancel":true}`。到期的复查和卡片回答分别创建 `timer.due` 和 `card.answered` 内部事件。事件来源只可查询自己提交的事件，无法读取这些内部事件。
- `GET /v1/runs/12/why` 同时提供 `facts` 和 `timeline`。后者按发生时间排序，每项含 `seq`、`at`、`kind`、`text`。以用户身份读取，导出日志时请保护业务内容。
