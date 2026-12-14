import { createInterface } from "node:readline"
import { version } from "./local.ts"
import type { Hub, Payload } from "./client.ts"

const text = { type: "string" }
const positive = { type: "integer", minimum: 1 }
const def = (name: string, description: string, properties: Payload, required: string[] = []) => ({
  name,
  description,
  inputSchema: { type: "object", properties, required, additionalProperties: false },
  ...(name === "why" ? {} : { outputSchema: { type: "object" } }),
})
const tools = [
  def("status", "当前任务与待处理卡片", { before: positive }),
  def("runs", "查阅已完成的轮次", { before: positive, rule: text }),
  def("why", "查看轮次详情", { run: positive }, ["run"]),
  def(
    "answer",
    "回答问题，选项从 0 开始",
    { card: positive, choice: { type: "integer", minimum: 0 }, text },
    ["card"],
  ),
  def("resolve", "结束卡片并记录原因", { card: positive, reason: text }, ["card", "reason"]),
  def("stop", "停止一个轮次", { run: positive }, ["run"]),
  def(
    "emit",
    "发送带唯一标识的事件",
    { id: text, type: text, summary: text, detail: text, subject: text, link: text },
    ["id", "type"],
  ),
  def("tell", "发送通知", { key: text, text }, ["key", "text"]),
  def("pause", "暂停规则", { rule: text, reason: text, until: text }, ["rule"]),
  def("resume", "恢复规则", { rule: text }, ["rule"]),
  def("replay", "补跑暂停期间的事件", { rule: text, since: text }, ["rule", "since"]),
  def("run", "手工触发一次", { rule: text, subject: text, reason: text }, ["rule"]),
]
export async function mcp(hub: Hub) {
  const enabled = tools.filter((t) =>
    ["emit", "tell"].includes(t.name) ? hub.options.source : hub.options.owner,
  )
  const send = (id: unknown, result?: unknown, code?: number, message?: string) =>
    process.stdout.write(
      JSON.stringify({ jsonrpc: "2.0", id, ...(code ? { error: { code, message } } : { result }) }) + "\n",
    )
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      send(null, null, -32700, "Invalid JSON")
      continue
    }
    if (msg?.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      send(null, null, -32600, "Invalid request")
      continue
    }
    if (msg.id === undefined) continue
    const { id, method, params } = msg
    if (method === "initialize") {
      const versions = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"]
      send(id, {
        serverInfo: { name: "cyclepilot", version },
        capabilities: { tools: {} },
        protocolVersion: versions.includes(params?.protocolVersion)
          ? params.protocolVersion
          : versions.at(-1),
      })
    } else if (method === "ping") send(id, {})
    else if (method === "tools/list") send(id, { tools: enabled })
    else if (method === "tools/call") {
      const tool = enabled.find((t) => t.name === params?.name)
      if (!tool) {
        send(id, null, -32602, "Unknown tool")
        continue
      }
      try {
        const args = params.arguments ?? {}
        const { properties, required } = tool.inputSchema
        if (
          typeof args !== "object" ||
          Array.isArray(args) ||
          required.some((k) => args[k] == null) ||
          Object.keys(args).some(
            (k) =>
              !Object.hasOwn(properties, k) ||
              (properties[k].type === "integer"
                ? !Number.isSafeInteger(args[k]) || args[k] < properties[k].minimum
                : typeof args[k] !== "string"),
          )
        )
          throw new Error("参数不符合工具定义")
        const result = await hub.call(tool.name, args)
        send(id, {
          content: [{ type: "text", text: JSON.stringify(result) }],
          ...(tool.name !== "why" && result && typeof result === "object" && !Array.isArray(result)
            ? { structuredContent: result }
            : {}),
        })
      } catch (e) {
        send(id, { isError: true, content: [{ type: "text", text: String(e) }] })
      }
    } else send(id, null, -32601, "Unknown method")
  }
}
