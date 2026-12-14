import { render, runText, localStamp, arg } from "./status.ts"
import { randomUUID } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"
import { createInterface } from "node:readline/promises"
import type { Hub, Payload } from "./client.ts"

export const json = (value: unknown) => console.log(JSON.stringify(value, null, 2))
const items = (v: any): Payload[] =>
  Array.isArray(v) ? v : Object.entries(v ?? {}).map(([id, data]) => ({ id, ...(data as object) }))
export function printCard(c: Payload) {
  console.log(
    "\n#" + c.id + "  " + (c.title ?? c.kind) + (c.rule ? " · " + c.rule : "") + "\n" + (c.text ?? ""),
  )
  c.options?.forEach((v: string, i: number) =>
    console.log("  " + (i + 1) + ". " + v + (i === c.recommend ? "（推荐）" : "")),
  )
  console.log("  cyclepilot answer " + c.id + (c.options?.length ? " " + ((c.recommend ?? 0) + 1) : ""))
}
export function printRuns(result: Payload, rule?: string) {
  if (!result.runs?.length) console.log("暂无轮次")
  else for (const run of result.runs) console.log(runText(run))
  if (result.nextBefore)
    console.log("下一页  cyclepilot runs " + (rule ? arg(rule) + " " : "") + "--before " + result.nextBefore)
}
export function printStatus(s: Payload) {
  console.log(render(s))
}
export function printWhy(detail: Payload) {
  if (detail.timeline?.length) {
    for (const step of detail.timeline) console.log(localStamp(step.at) + "  " + step.text)
    return
  }
  for (const f of detail.facts ?? []) {
    const kind = f.kind ?? f.type ?? f.action
    console.log(
      [
        localStamp(f.at ?? f.time),
        kind,
        f.rule?.name ?? (typeof f.rule === "string" ? f.rule : ""),
        f.event?.type,
        f.worker,
        f.session,
        f.result?.summary ?? f.summary,
        f.result?.error ?? f.error,
        f.card?.id ?? (typeof f.card === "number" ? "卡片 #" + f.card : ""),
      ]
        .filter(Boolean)
        .join("  "),
    )
  }
  if (!detail.facts?.length) json(detail)
}
export async function wakeups(hub: Hub, rule: string | undefined, limit: number) {
  const groups = new Map<string, Payload>()
  const seen = new Set<number>()
  let before: number | undefined
  do {
    const page = await hub.call("runs", { rule, before })
    for (const r of page.runs) {
      const id = r.id ?? r.run
      if (seen.has(id) || seen.size >= limit) continue
      seen.add(id)
      const facts = (await hub.call("why", { run: id })).facts ?? []
      const events: Payload[] = Array.isArray(r.events)
        ? r.events
        : facts
            .filter((f: Payload) => f.kind === "event")
            .map((f: Payload) => f.event)
            .filter(Boolean)
      const reasons = new Set<string>(
        events.map((e) => {
          if (typeof e !== "object") return "event"
          if (!e.source && e.type === "card.answer" && e.card) return "answer"
          if (!e.source && e.type === "timer.later" && e.key) return "timer"
          if (e.source === "cron" && e.type === "cron.tick") return "cron"
          if (e.source === "manual" && e.type === "run.manual") return "manual"
          return "event"
        }),
      )
      if (r.answers?.length) reasons.add("answer")
      if (r.timers?.length) reasons.add("timer")
      const reason = reasons.size > 1 ? "mixed" : ([...reasons][0] ?? "event")
      const key = JSON.stringify([r.rule, reason])
      if (!groups.has(key))
        groups.set(key, { rule: r.rule, reason, count: 0, failed: 0, usage: {}, coverage: {}, runs: [] })
      const row = groups.get(key)!
      row.count++
      if (r.error || facts.some((f: Payload) => f.result?.outcome === "failed")) row.failed++
      if (row.runs.length < 5) row.runs.push(id)
      for (const [k, v] of Object.entries(r.usage ?? {}))
        if (typeof v === "number") {
          row.usage[k] = (row.usage[k] ?? 0) + v
          row.coverage[k] = (row.coverage[k] ?? 0) + 1
        }
    }
    if (!page.nextBefore || page.nextBefore === before) break
    before = page.nextBefore
  } while (seen.size < limit)
  return { count: seen.size, groups: [...groups.values()] }
}
export async function tryDemo(hub: Hub) {
  const state = () => hub.call("status", {})
  const pending = (s: Payload) =>
    items(s.cards).find((c) => c.rule === "demo" && c.options?.length && (!c.state || c.state === "open"))
  const initial = await state()
  let card = pending(initial)
  if (!card) {
    const event = await hub.call("emit", {
      id: "demo-" + randomUUID(),
      type: "demo.start",
      subject: "demo",
      summary: "CyclePilot 试跑",
    })
    if (!event.routed?.length) throw new Error("demo.start 未匹配规则，请检查 rules.json")
    console.log("已提交试跑事件 #" + event.event)
    const start = Date.now()
    while (!card && Date.now() - start < 90000) {
      await sleep(300)
      const current = await state()
      card = pending(current)
      const run = items(current.runs).find((r) => r.rule === "demo")
      if (!card && run?.error) throw new Error("试跑未完成 · " + run.error)
    }
    if (!card) throw new Error("暂未收到问题，请运行 cyclepilot status 检查进度")
  }
  printCard(card)
  if (!process.stdin.isTTY) return
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  let response
  try {
    response = (await rl.question("输入选项序号或自定义回答，直接回车稍后回答 > ")).trim()
  } finally {
    rl.close()
  }
  if (!response) return
  const max = Math.max(0, ...items((await state()).runs).map((r) => r.id ?? r.run))
  await hub.call("answer", {
    card: card.id,
    ...(/^\d+$/.test(response) ? { choice: Number(response) - 1 } : { text: response }),
  })
  const start = Date.now()
  while (Date.now() - start < 90000) {
    await sleep(350)
    const done = items((await state()).runs).find(
      (r) => r.rule === "demo" && (r.id ?? r.run) > max && r.finishedAt,
    )
    if (done) {
      printRuns({ runs: [done] })
      return
    }
  }
  console.log("已回答，可通过 cyclepilot status 查看后续结果")
}
