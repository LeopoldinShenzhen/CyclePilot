import { spawn } from "node:child_process"
import { realpathSync, lstatSync } from "node:fs"
import { relative, resolve, isAbsolute, dirname, sep } from "node:path"
import { executable, type Turn, type Reading } from "../../worker/agents.ts"

// Resolve the nearest existing parent, rejecting both broken links and links outside cwd.
function inside(cwd: string, path: string) {
  if (typeof path !== "string" || !path || path.includes("\0")) return false
  try {
    const root = realpathSync(cwd)
    let f = resolve(cwd, path)
    const inTree = (name: string) => {
      const p = relative(root, name)
      return !isAbsolute(p) && p !== ".." && !p.startsWith(".." + sep)
    }
    if (!inTree(f) && !inTree(resolve(root, relative(cwd, f)))) return false
    while (!lstatSync(f, { throwIfNoEntry: false })) {
      const up = dirname(f)
      if (f === up) return false
      f = up
    }
    return inTree(realpathSync(f))
  } catch {
    return false
  }
}
export function permission(access: Turn["access"], cwd: string, call: any, options: any[]) {
  const kind = call?.kind
  const where = call?.locations
  const allow =
    access === "full" ||
    ["read", "search"].includes(kind) ||
    (access === "edit" &&
      kind === "edit" &&
      Array.isArray(where) &&
      where.length > 0 &&
      where.every((it) => inside(cwd, it?.path)))
  const option = options.find((x) => x.kind === (allow ? "allow_once" : "reject_once"))
  const outcome = option?.optionId
    ? { outcome: "selected", optionId: option.optionId }
    : { outcome: "cancelled" }
  return { outcome }
}

function choices(options: any[]): string[] {
  return options.flatMap((item) => (Array.isArray(item.options) ? choices(item.options) : [item.value]))
}

async function bridge(t: Turn, write: (r: Reading) => void) {
  const [file, ...args] = executable(t.command ?? [], t.cwd)
  const agent = spawn(file, args, { cwd: t.cwd, windowsHide: true, stdio: ["pipe", "pipe", "inherit"] })
  const tools = new Map<string, any>()
  const awaiting = new Map<number, { ok: (x: any) => void; fail: (err: Error) => void }>()
  let seq = 1,
    active = false,
    disconnected: Error | undefined,
    session = "",
    answer = "",
    lastMessage = "",
    restart = false
  function close(error: Error) {
    disconnected = error
    for (const { fail } of awaiting.values()) fail(error)
    awaiting.clear()
  }
  function send(message: any) {
    agent.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n")
  }
  function rpc(method: string, params: object): Promise<any> {
    if (disconnected) return Promise.reject(disconnected)
    const id = seq++
    return new Promise((ok, fail) => {
      awaiting.set(id, { ok, fail })
      send({ id, method, params })
    })
  }
  function remember(data: any) {
    const id = data?.toolCallId
    const value = { ...(id !== undefined ? tools.get(id) : {}), ...data }
    if (id !== undefined) tools.set(id, value)
    return value
  }
  function update(e: any) {
    if (e.sessionUpdate === "agent_message_chunk" && e.content?.type === "text") {
      if (e.messageId ? lastMessage !== e.messageId : restart) answer = ""
      restart = false
      lastMessage = e.messageId ?? ""
      answer += e.content.text
    }
    if (["tool_call", "tool_call_update", "agent_thought_chunk"].includes(e.sessionUpdate)) {
      if (e.sessionUpdate !== "tool_call_update" || ["failed", "completed"].includes(e.status)) restart = true
      if (e.toolCallId) remember(e)
    }
  }
  agent.once("error", close)
  agent.stdin.once("error", close)
  function receive(line: string) {
    try {
      if (!line.trim()) return
      const { id, method, params, result, error } = JSON.parse(line)
      if (!method) {
        const request = awaiting.get(id)
        if (request) {
          awaiting.delete(id)
          if (error) {
            const description = [
              error.message,
              typeof error.data === "string" ? error.data : error.data?.message,
            ]
              .filter(Boolean)
              .join(" ")
            request.fail(Object.assign(Error(description), { remote: true, reason: error.data?.reason }))
          } else request.ok(result)
        }
        return
      }
      const current = active && params?.sessionId === session
      if (method === "session/update" && current) update(params.update)
      if (id == null) return
      if (method === "session/request_permission") {
        const result = current
          ? permission(t.access, t.cwd, remember(params.toolCall), params.options ?? [])
          : { outcome: { outcome: "cancelled" } }
        send({ id, result })
      } else send({ id, error: { code: -32601, message: "Unsupported ACP operation" } })
    } catch {
      close(Error("ACP 返回的数据不是有效 JSON-RPC 消息"))
    }
  }
  // ACP frames end at LF. Unicode paragraph separators are ordinary JSON string characters.
  let buffer = ""
  agent.stdout.setEncoding("utf8")
  agent.stdout.on("data", (chunk: string) => {
    buffer += chunk
    let newline
    while ((newline = buffer.indexOf("\n")) !== -1) {
      receive(buffer.slice(0, newline))
      buffer = buffer.slice(newline + 1)
    }
    if (buffer.length > 16 * 1024 * 1024) close(Error("ACP 消息过长"))
  })
  agent.stdout.once("end", () => {
    if (buffer.trim()) receive(buffer)
    close(Error("ACP 连接已关闭"))
  })
  agent.stdout.once("error", close)
  try {
    const hello = await rpc("initialize", {
      protocolVersion: 1,
      clientInfo: { name: "cyclepilot", version: "1.0.0" },
      clientCapabilities: {},
    })
    if (hello.protocolVersion !== 1) throw Error("ACP 版本不兼容")
    const caps = hello.agentCapabilities ?? {}
    const target = { cwd: t.cwd, mcpServers: [] }
    let opened
    if (t.resume) {
      const method = caps.loadSession
        ? "session/load"
        : caps.sessionCapabilities?.resume
          ? "session/resume"
          : null
      if (!method) return write({ started: false, finished: true, error: "ACP 未提供会话接续能力" })
      try {
        opened = await rpc(method, { ...target, sessionId: t.resume })
      } catch (e: any) {
        if (
          e.remote &&
          e.reason !== "thread_active_writer" &&
          !/in use|active writer|already open|正在别处打开/i.test(e.message)
        )
          return write({ started: false, finished: true, error: String(e) })
        throw e
      }
      session = t.resume
    } else {
      opened = await rpc("session/new", target)
      session = opened.sessionId
    }
    if (!session) throw Error("ACP 未返回会话编号")
    let opts = opened?.configOptions ?? []
    for (const [category, value] of [
      ["model", t.model],
      ["thought_level", t.effort],
    ]) {
      if (!value) continue
      const item = opts.find((x: any) => x.category === category && x.type === "select")
      const old = category === "model" ? opened?.models : null
      const allowed: string[] = item
        ? choices(item.options)
        : old?.availableModels?.map((x: any) => x.modelId)
      if (!allowed?.length) continue
      if (!allowed.includes(value))
        throw Error(category + " 不可选 " + value + "，可用选项 " + allowed.join(", "))
      if (item) {
        if (item.currentValue !== value) {
          const updated = await rpc("session/set_config_option", {
            sessionId: session,
            configId: item.id,
            value,
          })
          opts = updated?.configOptions ?? opts
        }
      } else if (old.currentModelId !== value)
        await rpc("session/set_model", { sessionId: session, modelId: value })
    }
    active = true
    const response = rpc("session/prompt", { sessionId: session, prompt: [{ type: "text", text: t.prompt }] })
    write({ started: true, session })
    const result = await response
    if (result.stopReason !== "end_turn") throw Error("ACP 回复中断 " + result.stopReason)
    if (!answer.trim()) throw Error("ACP 返回空消息")
    const reading: Reading = { session, started: true, finished: true, text: answer.trim() }
    if (result.usage)
      reading.usage = {
        input: result.usage.inputTokens,
        output: result.usage.outputTokens,
        cached: result.usage.cachedReadTokens,
      }
    write(reading)
  } catch (e) {
    const keep = session || t.resume
    write({
      started: active || !!t.resume,
      finished: true,
      error: String(e),
      ...(keep ? { session: keep } : {}),
    })
  } finally {
    agent.stdout.destroy()
    agent.stdin.end()
    agent.kill()
    const timeout = setTimeout(() => {
      if (agent.exitCode === null) agent.kill("SIGKILL")
    }, 1000)
    timeout.unref()
  }
}
if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const write = (r: Reading) => console.log(JSON.stringify(r))
  let resume: string | undefined
  try {
    const turn = JSON.parse(process.argv[2])
    resume = turn.resume
    await bridge(turn, write)
  } catch (e) {
    write({ started: !!resume, session: resume, finished: true, error: String(e) })
  }
}
