import { spawnSync } from "node:child_process"
import { writeFileSync, renameSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { executable } from "../../worker/agents.ts"
import { read, respond } from "./runtime.ts"

export type Query = (args: string[]) => any
export class LoginRequired extends Error {}
export const lark: Query = (args) => {
  const [program, ...rest] = executable(["lark-cli", ...args, "--as", "user", "--format", "json"])
  const res = spawnSync(program, rest, {
    encoding: "utf8",
    timeout: 60000,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  })
  let response: any
  try {
    response = JSON.parse(res.stdout)
  } catch {}
  if (res.status !== 0 || !response || response.ok === false || response.code) {
    if (
      /auth|not logged|access.token|登录|授权|permission|9999166/.test(
        (res.stderr + " " + res.stdout).toLowerCase(),
      )
    )
      throw new LoginRequired()
    throw Error("读取失败，请核对本人登录状态、数据来源和服务可用性")
  }
  return response.data ?? response
}

export function inbox(cfg: any, now = Date.now(), request: Query = lark) {
  const {
    maxMessages = 30,
    folderId = "INBOX",
    lookbackHours = 24,
    onlyUnread = true,
    bodyChars = 1200,
    skipSenders = [],
  } = cfg
  if (
    !Number.isInteger(maxMessages) ||
    maxMessages < 1 ||
    maxMessages > 400 ||
    !Number.isInteger(bodyChars) ||
    bodyChars < 1 ||
    !Number.isFinite(lookbackHours) ||
    lookbackHours <= 0
  )
    throw Error("无效邮件采集范围")
  const filter = JSON.stringify({
    folder_id: folderId,
    ...(onlyUnread ? { is_unread: true } : {}),
    time_range: {
      start_time: new Date(now - lookbackHours * 3600000).toISOString(),
      end_time: new Date(now).toISOString(),
    },
  })
  const skip = new Set(skipSenders.map((x: string) => x.toLowerCase()))
  const seen = new Set<string>()
  const selected = new Map<string, any>()
  let complete = false,
    token = "",
    examined = 0
  while (selected.size < maxMessages) {
    if (seen.has(token)) throw Error("邮件分页令牌重复")
    seen.add(token)
    const page = request([
      "mail",
      "+triage",
      "--max",
      String(Math.min(100, maxMessages)),
      "--filter",
      filter,
      ...(token ? ["--page-token", token] : []),
    ])
    if (!Array.isArray(page.messages)) throw Error("邮件列表格式错误")
    let exhausted = true
    for (const msg of page.messages) {
      if (selected.size >= maxMessages) {
        exhausted = false
        break
      }
      examined++
      const raw = msg.head_from ?? msg.from
      const from = String(raw?.address ?? raw?.email ?? raw ?? "")
      const address = (from.match(/<([^>]+)>/)?.[1] ?? from).trim().toLowerCase()
      if (!address || !msg.message_id) throw Error("邮件缺少必要信息")
      if (skip.has(address)) continue
      selected.set(msg.message_id, {
        id: msg.message_id,
        subject: msg.subject,
        from,
        date: msg.date ?? msg.received_time,
      })
    }
    token = page.page_token ?? ""
    if (page.has_more && !token) throw Error("缺少邮件分页令牌")
    if (!token || page.has_more === false) {
      complete = exhausted
      break
    }
  }
  const ids = [...selected.keys()],
    messages: any[] = []
  for (let i = 0; i < ids.length; i += 20) {
    const batch = ids.slice(i, i + 20)
    const data = request(["mail", "+messages", "--message-ids", batch.join(","), "--html=false"])
    if (data.unavailable_message_ids?.length || !Array.isArray(data.messages))
      throw Error("部分邮件正文未取回")
    for (const id of batch) {
      const msg = data.messages.find((row: any) => (row.message_id ?? row.id) === id)
      if (!msg) throw Error("邮件正文缺失")
      const text = String(msg.body_plain_text ?? msg.body_text ?? msg.text ?? msg.body?.text ?? "")
      messages.push({
        ...selected.get(id),
        text: text.slice(0, bodyChars),
        truncated: text.length > bodyChars,
      })
    }
  }
  return { scanned: { complete, examined }, messages }
}

export function weekly(cfg: any, now = Date.now(), request: Query = lark) {
  const { reportRule, reportUsers, tables = [] } = cfg
  if (!reportRule || !Array.isArray(reportUsers) || !reportUsers.length)
    throw Error("需指定汇报规则和授权人员")
  const end = Math.floor(now / 1000),
    start = end - 7 * 86400
  const reports: any[] = [],
    snapshots: any[] = []
  let page_token = ""
  const seen = new Set<string>()
  for (;;) {
    if (seen.has(page_token)) throw Error("汇报分页令牌重复")
    seen.add(page_token)
    const body = { commit_start_time: start, commit_end_time: end, page_size: 20, page_token }
    const page = request(["api", "POST", "/open-apis/report/v1/tasks/query", "--data", JSON.stringify(body)])
    if (!Array.isArray(page.items)) throw Error("周报列表无效")
    for (const entry of page.items) {
      if (
        entry.rule_name !== reportRule ||
        !reportUsers.includes(entry.from_user_id) ||
        !(entry.commit_time >= start && entry.commit_time <= end)
      )
        continue
      reports.push({
        task: entry.task_id,
        user: entry.from_user_id,
        submitted: entry.commit_time,
        items: entry.form_contents
          ?.filter((x: any) => x.field_value)
          .map((x: any) => ({ name: x.field_name, value: x.field_value })),
      })
    }
    if (!page.has_more) break
    if (!page.page_token) throw Error("周报未提供下一页")
    page_token = page.page_token
  }
  for (const table of tables) {
    if (!table.baseToken || !table.tableId || !Array.isArray(table.fields) || !table.fields.length)
      throw Error("表格配置无效")
    const rows: any[] = []
    let version: any
    for (;;) {
      const p = request([
        "base",
        "+record-list",
        "--base-token",
        table.baseToken,
        "--table-id",
        table.tableId,
        "--offset",
        String(rows.length),
        "--limit",
        "100",
        ...table.fields.flatMap((v: string) => ["--field-id", v]),
      ])
      const current = p.version ?? p.revision ?? p.table_version
      if (rows.length && current !== version) throw Error("表格已发生变化，请重新读取")
      version = current
      const items = p.data ?? p.records ?? p.rows ?? p.items
      if (!Array.isArray(items) || typeof p.has_more !== "boolean" || (!items.length && p.has_more))
        throw Error("表格分页不完整")
      for (const record of items) {
        const values = record.fields ?? record
        const fields = p.fields ?? table.fields
        rows.push(
          Object.fromEntries(
            table.fields.map((field: string) => [
              field,
              Array.isArray(values) ? values[fields.indexOf(field)] : values[field],
            ]),
          ),
        )
      }
      if (!p.has_more) break
      if (rows.length > 100000) throw Error("表格过大，请缩小读取范围")
    }
    snapshots.push({ name: table.name, url: table.url, version, rows })
  }
  return { reports, tables: snapshots }
}

export function snapshot(kind: "inbox" | "brief", context: any, collect: () => object) {
  const answer = context.answers?.at(-1)
  if (answer?.choice === 1) return "没事可做：本期已按本人选择跳过"
  if (!answer && context.open?.some((c: any) => c.title === "请恢复本人飞书授权"))
    return "没事可做：等待本人授权"
  try {
    const data = collect()
    const id = randomUUID(),
      path = kind === "inbox" ? "inbox-input.json" : "weekly-input.json"
    const stage = path + "." + id
    writeFileSync(stage, JSON.stringify({ id, at: new Date().toISOString(), ...data }, null, 2), {
      flag: "wx",
      mode: 0o600,
    })
    renameSync(stage, path)
    return respond("资料采集完成", [
      { id, type: kind + ".ready", subject: id, summary: "私有快照 " + path + " 已更新" },
    ])
  } catch (e) {
    if (!(e instanceof LoginRequired)) throw e
    const ask = {
      title: "请恢复本人飞书授权",
      text: "登录或只读权限失效。请自行恢复后继续，或跳过本期。",
      options: ["继续", "本期先跳过"],
      key: kind + "-auth",
    }
    const tick = String.fromCharCode(96).repeat(3)
    return "等待本人恢复登录\n" + tick + "cyclepilot\n" + JSON.stringify({ ask: [ask] }) + "\n" + tick
  }
}
