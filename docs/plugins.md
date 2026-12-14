# CyclePilot 插件开发

## 本地试跑

Node.js 24 或更新版本可直接运行仓库中的三个示例。以下命令在项目根目录执行，Windows PowerShell、macOS 和 Linux 通用。

```sh
node --test tests/examples-plugins.test.ts
```

测试会创建隔离目录，给虚构订单签名并核对原始字节，启动 Node 子进程，解析通知，再把两个版本的卡片写入同一个文件。全部数据都在本地，测试完会清理目录。

| 插件 | 示例 | 在哪里选择 |
| --- | --- | --- |
| 事件来源 | [hello-source](../examples/plugins/hello-source/source.ts) | `rules.json` 的 `sources.<名称>.adapter` |
| 执行器 | [hello-agent](../examples/plugins/hello-agent/agent.ts) | `rules.json` 的 `agents.<名称>.use` |
| 通知通道 | [hello-channel](../examples/plugins/hello-channel/channel.ts) | `config.json` 的 `channels.<名称>.use`，并在 `rules.json` 注册同名通道 |

把每个示例文件夹复制到数据目录中的 `plugins/`，例如 `.cyclepilot/plugins/hello-agent/agent.ts`。数据目录默认在用户主目录下，可用 `CYCLEPILOT_HOME` 更改。也能把单个插件放在独立 Git 仓库根目录，运行 `cyclepilot add <Git 地址或本地仓库路径>`。目录名称使用小写字母、数字和连字符。安装后重启相关服务。

已安装插件优先于同名内置模块。请在启用前审查代码，插件会以当前账户的权限运行。第三方插件使用 Node 内置模块和自己目录里的文件，不要相对引用 CyclePilot 源码目录。TypeScript 请使用能直接擦除的类型声明，导入本地文件时写明扩展名。

### 组合示例

把下列配置合并到 `rules.json`，保留已有的执行器、通道和规则。`cwd` 取执行端上已存在的目录。若使用 Windows 绝对路径，请按 JSON 格式写成 `"D:\\work\\orders"`。

```json
{
  "sources": { "shop": { "adapter": "hello-source" } },
  "agents": { "auditor": { "worker": "local", "use": "hello-agent" } },
  "channels": { "files": { "name": "订单通知" } },
  "rules": [
    {
      "name": "订单检查",
      "when": { "source": "shop", "types": ["order.created"] },
      "to": "auditor",
      "prompt": "统计订单事件，完成后发出通知。",
      "cwd": "~/orders",
      "channels": ["files"]
    }
  ]
}
```

启动过中台后可运行 `cyclepilot key new channel files` 创建通道密钥。把返回值和一个私有目录的绝对路径填入 `config.json` 的 `channels`，例如下方的 `files` 条目。目录中会保存卡片正文。核对 `cyclepilot check` 的输出后重启。

```json
{
  "channels": {
    "files": {
      "use": "hello-channel",
      "key": "<上一步取得的通道密钥>",
      "directory": "D:\\private\\order-cards"
    }
  }
}
```

## 事件来源

`source.ts` 默认导出一个函数，参数为 `{headers, body, secret}`。`headers` 的键为小写，`body` 是原始 Buffer。`secret` 从环境变量或数据目录的 `secrets.env` 读取，名称是 `CYCLEPILOT_SECRET_` 加大写来源名，连字符替换成下划线。示例使用 `CYCLEPILOT_SECRET_SHOP`。发送端也需保存同一密钥。

示例向 `POST /v1/in/shop` 发送 UTF-8 JSON，例如 `{"id":"42","note":"请复核"}`。请求头 `X-Order-Signature` 填写请求体原始字节的 HMAC-SHA256 十六进制摘要。签名后不要改变空白或换行。

插件先验证签名，再把有效载荷转换成事件数组。`id` 在同一来源中唯一，重复投递同一事件时保持不变。`type` 用于匹配规则，`subject` 表示业务对象。外部文本放进 `summary` 和 `detail`。不可透传外部提供的工作目录、身份、执行器或权限设置。无需接收的事件可返回空数组。

## Agent

`agent.ts` 默认导出一个对象。

| 方法 | 约定 |
| --- | --- |
| `command(turn)` | 返回字符串数组，第一项是程序，其余各项分别作为独立参数传递。 |
| `read(stdout, code, stderr)` | 解析输出快照。运行中 `code` 为 `null`，可多次调用。返回进度、会话、用量或最终文本。 |
| `link(session)` | 可选，返回打开会话的链接。 |
| `check(program)` | 可选，检查程序可用性。正常时返回 `null`，否则给出处理建议。 |

`turn` 提供 `prompt`、`cwd`、`folder`、`contextFile`、`access`、`session` 和 `resume`。新会话的 `resume` 为 `null`，恢复时为上轮的会话编号。还可以读取 `model`、`effort`、`tier`、`program`、`command` 以及规则与执行器配置 `rule`、`agent`。每轮子进程通过 `CYCLEPILOT_CONTEXT` 和 `CYCLEPILOT_RUN` 取得资料路径和轮次编号。

进程收到任务后返回 `started: true`，包括中途失败的情况。接续会话失败且尚未开始时，Worker 可改用新会话。业务已开始后应保留原会话和 `error`，避免误以为没有执行。最终回答放在 `text`，业务真正结束才设置 `finished: true`。支持接续时返回 `session`。限额类失败可附带含时区的 `limitedUntil`。

单次用量放入 `usage`，会话累计值放入 `sessionUsage`。可上报 `input`、`output`、`cached` 和美元 `cost`。`input` 包含缓存读取和写入。Worker 会对累计量求差，续接时缺少基准值或计数器回退时略过这一项。请勿在两种用量里重复上报同一个字段。

### 通用命令

已有 CLI 可以直接使用 `use: "command"`。以下片段放在 `agents` 中。请把脚本替换为实际文件。

```json
{
  "local-command": {
    "worker": "local",
    "use": "command",
    "command": ["node", "D:\\tools\\task.mjs", "{prompt}", "{context}"],
    "timeout": 30
  }
}
```

支持 `{prompt}`、`{context}`、`{cwd}`、`{model}` 和 `{effort}`，每个参数仅替换一遍。路径包含空格时保留为一项。Windows 支持 .exe、.com、.ps1 和可识别的 npm .cmd 启动文件。其他批处理建议改成 `["node","脚本路径",...]`。退出码为零时读取标准输出，非零时记录失败。标准错误留给诊断信息。`timeout` 用分钟表示，默认 180。

专用适配器把 `read`、`edit`、`full` 映射到各自程序的权限模式。`command` 按本机账户执行，无法约束任意程序的文件、网络和系统调用。ACP 只处理主动发出的授权请求。只读和搜索用一次性授权，编辑模式额外允许工作目录内的文件编辑。敏感任务请使用独立系统账户或隔离环境。

### 回执

一般任务首行直接总结。需要后续动作时在结尾附一个 `cyclepilot` 代码块。提问后退出，收到回答会开始新一轮。

````text
已完成检查，等待确认。
```cyclepilot
{"ask":[{"title":"是否继续？","text":"数据已核对，请确认后续处理方式。","options":["继续","暂停"],"key":"continue"}]}
```
````

`ask` 提交问题，`notice` 发通知，`resolve` 关闭已有卡片，`later` 预约或取消复查，`events` 发出规则授权的后续事件。以「没事可做：」开头会标记为空闲，以「没跑成：」开头会标记为可重试失败。回执解析失败时，有会话的执行器可专门修复格式两次。仍无法读取时保留原结论并通知用户查看本地输出。运行资料保存在 `worker/runs/<轮次>-<尝试序号>/`，已提交记录默认保留 14 天。

## 通知通道

`channel.ts` 默认导出异步函数，接收 `{hub,options,signal,log}`。`options` 为通道配置。通道在 `signal.aborted` 时退出。

1. 调用 `hub.nextCard(50)` 长轮询，返回的 `card` 可能为空。
2. 首次创建消息时保存外部消息编号 `ref`。再次收到同一张卡片时，优先更新原消息，处理相同版本也应得到同一结果。
3. 发送成功后调用 `hub.delivered(id,version,ref)`。发送失败时调用 `hub.failed(id,version,reason)`。若仅确认请求失败，应保留先前的发送结果以便重试。
4. 带交互的通道在核对发送者身份后，可用 `hub.answer(id,{by,ref,choice})` 转交回答。`choice` 从零开始，也可改用 `text`。在规则中配置允许回答的 `answerers`。

文件通道只写本地摘要，不保存回答链接。可通过 `cyclepilot status` 查看待处理卡片，再用 `cyclepilot answer <卡片编号> <选项序号>` 作答。CLI 选项序号从 1 开始。
