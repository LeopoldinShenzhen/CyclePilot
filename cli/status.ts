import type { Payload } from "./client.ts"
const states: Record<string, string> = {
  queued: "排队中",
  claimed: "执行中",
  unknown: "等待确认",
  cancelled: "已停止",
  done: "已完成",
  nothing: "无需处理",
  failed: "失败",
  stopped: "已停止",
}
const entries = (data: any): Payload[] =>
  Array.isArray(data) ? data : Object.entries(data ?? {}).map(([id, value]) => ({ id, ...(value as object) }))
const clean = (s: any) =>
  String(s ?? "")
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)]+)\)/g, "$1 $2")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
export function width(s: string) {
  let n = 0
  for (const ch of s.replace(/\x1b\[[0-9;]*m/g, "")) {
    if (/[\p{Mark}\u200D]/u.test(ch)) continue
    n +=
      /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7AF\uF900-\uFAFF\uFE10-\uFE6F\uFF01-\uFF60\p{Extended_Pictographic}]/u.test(
        ch,
      )
        ? 2
        : 1
  }
  return n
}
const pad = (s: string, n: number) => s + " ".repeat(Math.max(0, n - width(s)))
function fit(s: string, n: number) {
  if (width(s) <= n) return s
  let count = 0,
    result = ""
  for (const part of s) {
    count += width(part)
    if (count >= n) break
    result += part
  }
  return result + "…"
}
export function arg(s: string, win = process.platform === "win32") {
  if (/^[\p{Letter}\p{Number}_.:/][\p{Letter}\p{Number}_./:#-]*$/u.test(s)) return s
  return "'" + (win ? s.replace(/['‘’‚‛]/g, (x) => x + x) : s.replaceAll("'", "'\\''")) + "'"
}
export function localStamp(iso: string) {
  const d = new Date(iso)
  if (!Number.isFinite(d.valueOf())) return ""
  const pair = (n: number) => String(n).padStart(2, "0")
  return (
    pair(d.getMonth() + 1) +
    "-" +
    pair(d.getDate()) +
    " " +
    pair(d.getHours()) +
    ":" +
    pair(d.getMinutes()) +
    ":" +
    pair(d.getSeconds())
  )
}
function daily(period: string, row: Payload) {
  const amount = Number(row.cost ?? 0)
  const fields = [pad(period, 10) + row.rounds + " 轮"]
  if (row.rounds) {
    fields.push(
      row.rounds === row.missingTokens
        ? "Token 未上报"
        : Number(row.tokens ?? 0).toLocaleString("en-US") + " Token",
    )
    if (row.cached && row.tokens)
      fields.push("缓存 " + Math.min(100, Math.round((row.cached / row.tokens) * 100)) + "%")
    fields.push(
      row.rounds === row.missingCost
        ? "费用未上报"
        : amount > 0 && amount < 0.01
          ? "<$0.01"
          : "$" + amount.toFixed(2),
    )
    if (row.missingTokens && row.missingTokens !== row.rounds)
      fields.push("缺 " + row.missingTokens + " 轮用量")
    if (row.missingCost && row.missingCost !== row.rounds) fields.push("缺 " + row.missingCost + " 轮费用")
  }
  return fields.join(" · ")
}
export function runText(r: Payload) {
  const stamp = localStamp(r.finishedAt ?? r.startedAt ?? r.createdAt)
  return [
    "#" + (r.id ?? r.run),
    stamp,
    r.rule,
    r.lane,
    r.agent,
    r.retryAt && !r.finishedAt ? "待重试" : (states[r.state] ?? r.state),
    r.summary || r.error,
  ]
    .map(clean)
    .filter(Boolean)
    .join("  ")
}
export function render(s: Payload, opts: { columns?: number; color?: boolean } = {}) {
  const cols = opts.columns ?? process.stdout.columns ?? 110
  const color = opts.color ?? (!!process.stdout.isTTY && process.env.NO_COLOR === undefined)
  const out: string[] = []
  const line = (text: string, ansi?: number) => {
    const formatted = fit(text, cols)
    out.push(color && ansi ? "\x1b[" + ansi + "m" + formatted + "\x1b[0m" : formatted)
  }
  const section = (title: string) => {
    line("")
    line(title, 36)
  }
  const now = s.now ?? new Date().toISOString()
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: s.timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone: s.timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })
  const clock = (stamp: string) => {
    const v = Date.parse(stamp)
    if (!Number.isFinite(v)) return "—"
    const d = day.format(v),
      today = day.format(Date.parse(now)),
      yesterday = day.format(Date.parse(now) - 86400000)
    return (d === today ? "" : d === yesterday ? "昨天 " : d.slice(5) + " ") + time.format(v)
  }
  const runs = entries(s.runs),
    cards = entries(s.cards),
    totals = s.totals ?? {}
  const waiting = cards.filter((c) => c.kind === "ask" || c.options?.length)
  const live = runs.filter((r) => ["claimed", "queued", "unknown"].includes(r.state))
  line(
    "等你 " +
      waiting.length +
      " · 在跑 " +
      (totals.claimed ?? live.filter((r) => r.state === "claimed").length) +
      " · 排队 " +
      (totals.queued ?? live.filter((r) => r.state === "queued").length) +
      " · 今日完成 " +
      (totals.doneToday ?? s.spending?.today?.rounds ?? 0),
    1,
  )
  if (s.spending?.today) line(daily("今天", s.spending.today))
  if (s.spending?.week) line(daily("最近 7 天", s.spending.week))
  const card = (c: Payload) => {
    line("  #" + c.id + "  " + clean(c.title) + (c.rule ? " · " + clean(c.rule) : ""), 33)
    if (c.text) line("    " + clean(c.text))
    c.options?.forEach((x: string, i: number) =>
      line("    " + (i + 1) + ". " + clean(x) + (i === c.recommend ? "（推荐）" : "")),
    )
    line("    cyclepilot answer " + c.id + (c.options?.length ? " " + ((c.recommend ?? 0) + 1) : ""))
  }
  if (waiting.length) {
    section("等待回答")
    waiting.forEach(card)
  }
  if (live.length) {
    section("进行中")
    for (const r of live) line("  " + runText(r) + (r.retryAt ? " · " + clock(r.retryAt) + " 重试" : ""))
  }
  if (entries(s.pauses).length) {
    section("暂停的规则")
    for (const p of entries(s.pauses)) {
      line("  " + clean(p.rule) + (p.reason ? " · " + clean(p.reason) : ""))
      line(
        "    " +
          clock(p.since) +
          " 起" +
          (p.until ? "，到 " + clock(p.until) + " 恢复" : "") +
          (p.skipped ? "，跳过 " + p.skipped.count + " 条事件" : ""),
      )
      for (const e of entries(p.skipped?.events).slice(0, 5))
        line("    " + clock(e.receivedAt) + "  " + clean(e.subject) + "  " + clean(e.summary ?? e.type))
      if (p.skipped?.count > 5) line("    共 " + p.skipped.count + " 条，显示最近 5 条")
    }
  }
  const notices = cards.filter((c) => !waiting.includes(c))
  if (notices.length) {
    section("待处理通知")
    notices.forEach(card)
  }
  section("执行端与通道")
  for (const a of [...entries(s.agents), ...entries(s.channels), ...entries(s.sources)]) {
    const quota = a.limited
      ? "用量到上限，" + clock(a.limited.until) + " 自动恢复" + (a.fallback ? "，交给 " + a.fallback : "")
      : ""
    const failure = a.lastFailure ? "投递失败 · " + clean(a.lastFailure.error) : ""
    line(
      "  " +
        [a.name ?? a.id, a.worker, quota || failure || (a.online ? "在线" : "离线")]
          .map(clean)
          .filter(Boolean)
          .join("  "),
    )
  }
  const rules = [...entries(s.lines), ...entries(s.elsewhere)]
  if (rules.length) {
    section("规则 · " + (s.timezone ?? "本地时间"))
    const labels = rules.map((r) => clean(r.name ?? r.id ?? r.rule))
    const col = Math.min(Math.max(...labels.map(width)), Math.floor(cols / 2))
    rules.forEach((r, i) =>
      line(
        "  " +
          pad(fit(labels[i], col), col) +
          "  " +
          (r.nextAt ? clock(r.nextAt) : (r.cron ?? r.when?.types?.join(", ") ?? "手动")) +
          "  " +
          clean(r.to) +
          (r.paused ? "  已暂停" : ""),
      ),
    )
  }
  if (s.timers?.length) {
    section("复查安排")
    for (const t of s.timers) line("  " + clock(t.at) + "  " + clean(t.rule) + "  " + clean(t.about ?? t.key))
  }
  if (s.unrouted?.length) {
    section("未匹配的事件")
    for (const e of s.unrouted.slice(0, 5)) line("  " + clean(e.type) + "  " + clean(e.summary))
  }
  const ended = runs.filter((r) => !live.includes(r))
  if (ended.length) {
    section("最近的轮次")
    for (const r of ended.slice(0, 10)) {
      line("  " + runText(r))
      if (r.state === "cancelled" && r.eventCount > 0)
        line(
          "    本轮 " +
            r.eventCount +
            " 条事件不会自动重跑。重新触发可用 cyclepilot run " +
            arg(r.rule) +
            (r.lane ? " --subject " + arg(r.lane) : ""),
        )
    }
  }
  if (s.recentCards?.length) {
    section("最近的卡片")
    for (const c of s.recentCards.slice(0, 5))
      line(
        "  #" +
          c.id +
          "  " +
          clean(c.title) +
          "  " +
          clean((c.result ?? c.answer ?? c.text ?? "").split("\n")[0]),
      )
  }
  return out.join("\n")
}
