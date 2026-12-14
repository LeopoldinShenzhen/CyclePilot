import { nextCron } from "./cron.ts"
import type { Scheduler } from "./scheduler.ts"
import { keyOf } from "./store.ts"
import { check } from "../protocol/validate.ts"
export function publicRun(r: any, tags: string[] = []) {
  const { job, claim, sessionAgent, ...rest } = r
  const events = [
    ...(r.events ?? []).filter((e: any) => !e.trigger),
    ...(r.answers ?? []).map((a: any) => ({ type: "card.answer", card: a.card })),
    ...(r.timers ?? []).map((t: any) => ({ type: "timer.later", key: t.key })),
  ]
  return {
    ...rest,
    events: events.slice(-20).reverse(),
    run: r.id,
    eventCount: events.length,
    tags,
    claimedAt: r.startedAt ?? null,
    notBefore: r.retryAt ?? null,
    stopping: !!r.stopping,
    manual: !!r.manual,
  }
}
export function outcome(s: Scheduler, id: number, source: string) {
  const db = s.db,
    e = db.get("event", id)
  check(e && !e.internal && !e.hops && e.input.source === source, "未知事件", 404)
  const runs = e.runs.map((n: number) => {
    const r = db.get("run", n),
      mixed = r.events.some((a: any) => a.source !== source)
    return {
      run: n,
      rule: r.rule,
      state: r.state,
      attempts: r.attempts,
      error: r.error,
      finishedAt: r.finishedAt,
      summary: mixed ? null : r.summary,
      events: mixed ? null : (r.emitted ?? []),
    }
  })
  return { event: id, routed: e.routed, paused: e.paused, runs }
}
export function page(s: Scheduler, before = Infinity, rule?: string, completed = true, limit = 60) {
  const clause = rule ? " AND json_extract(body,'$.rule')=?" : ""
  const filter = completed ? " AND json_extract(body,'$.state') NOT IN ('queued','claimed')" : ""
  const rows = s.db
    .sql(
      "SELECT body FROM view_rows WHERE space='run' AND CAST(k AS INTEGER)<?" +
        clause +
        filter +
        " ORDER BY CAST(k AS INTEGER) DESC LIMIT ?",
    )
    .all(Number.isFinite(before) ? before : Number.MAX_SAFE_INTEGER, ...(rule ? [rule] : []), limit + 1)
    .map((r) => JSON.parse(String(r.body)))
  const runs = rows.slice(0, limit).map((r) => publicRun(r, s.rule(r.rule)?.tags))
  return { runs, nextBefore: rows.length > limit ? runs.at(-1).id : null, hasMore: rows.length > limit }
}
function spend(rows: any[]) {
  const v = { rounds: rows.length, tokens: 0, cached: 0, cost: 0, missingTokens: 0, missingCost: 0 }
  for (const r of rows) {
    const u = r.usage ?? {}
    v.tokens += (u.input ?? 0) + (u.output ?? 0)
    v.cached += u.cached ?? 0
    v.cost += u.cost ?? 0
    if (u.input == null && u.output == null) v.missingTokens++
    if (u.cost == null) v.missingCost++
  }
  return v
}
export function snapshot(s: Scheduler, now: string, before = Infinity) {
  const db = s.db,
    c = s.cfg
  const timezone = c.timezone
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: timezone })
  const today = day.format(Date.parse(now))
  const metrics = db
    .sql(
      `SELECT json_extract(body,'$.rule') AS rule,json_extract(body,'$.agent') AS agent,
    json_extract(body,'$.state') AS state,json_extract(body,'$.attempts') AS attempts,
    json_extract(body,'$.startedAt') AS startedAt,json_extract(body,'$.finishedAt') AS finishedAt,
    json_extract(body,'$.usage') AS usage FROM view_rows WHERE space='run'`,
    )
    .all()
    .map((r: any) => ({
      ...r,
      today: r.finishedAt && day.format(Date.parse(r.finishedAt)) === today,
      usage: r.usage ? JSON.parse(r.usage) : null,
    }))
  const done = metrics.filter((r) => r.finishedAt)
  const billable = done.filter((r) => r.startedAt || r.usage)
  const spending = {
    today: spend(billable.filter((r) => r.today)),
    week: spend(billable.filter((r) => Date.parse(now) - Date.parse(r.finishedAt) <= 604800000)),
  }
  const counts = (items: any[]) => {
    const count = (state: string) => items.filter((r) => r.state === state).length
    const usage = { input: 0, output: 0, cost: 0 }
    for (const r of items)
      for (const field of ["input", "output", "cost"] as const) usage[field] += r.usage?.[field] ?? 0
    return {
      running: count("claimed"),
      done: count("done"),
      doneToday: items.filter((r) => r.today && r.state === "done").length,
      unknown: count("unknown"),
      queued: count("queued"),
      nothing: count("nothing"),
      retrying: items.filter((r) => r.state === "queued" && r.attempts > 0).length,
      usage,
    }
  }
  const online = (role: string, id: string) => {
    const seenAt = db.get("online", keyOf(role, id))?.seenAt ?? null
    return { seenAt, online: !!seenAt && Date.parse(now) - Date.parse(seenAt) <= 180000 }
  }
  const agents = Object.entries<any>(c.agents).map(([id, a]) => ({
    id,
    name: a.name ?? id,
    worker: a.worker,
    use: a.use ?? id,
    model: a.model,
    fallback: a.fallback,
    ...online("worker", a.worker),
    program: a.program,
    totals: counts(metrics.filter((r) => r.agent === id)),
    limited: db.get("limit", id)?.until > now ? db.get("limit", id) : null,
  }))
  const channels = Object.entries<any>(c.channels).map(([id, a]) => {
    const row = db
      .sql(
        "SELECT body FROM view_rows WHERE space='delivery' AND json_extract(body,'$.channel')=? AND json_extract(body,'$.issued') IS NOT NULL ORDER BY json_extract(body,'$.card') DESC LIMIT 1",
      )
      .get(id)
    const latest = row ? JSON.parse(String(row.body)) : null
    const lastFailure = latest?.error
      ? { card: latest.card, tries: latest.tries, error: latest.error, givenUp: !!latest.givenUp }
      : undefined
    return { id, name: a.name ?? id, ...online("channel", id), lastFailure }
  })
  const sources = Object.entries<any>(c.sources).map(([id, a]) => ({
    id,
    name: a.name ?? id,
    ...online("source", id),
    events: db
      .sql(
        "SELECT COUNT(*) AS n FROM view_rows WHERE space='event' AND json_extract(body,'$.input.source')=?",
      )
      .get(id)!.n,
  }))
  const pauses = db
    .all("pause")
    .filter((p) => !p.until || p.until > now)
    .map((p) => s.pauseInfo(p))

  const lines = c.rules.map((r: any) => {
    const schedule = db.get("schedule", r.name)
    const items = metrics.filter((x) => x.rule === r.name)
    return {
      id: r.name,
      name: r.name,
      group: r.group ?? r.name,
      agent: r.to,
      source: r.when.source ?? "cron",
      types: r.when.types ?? [],
      every: r.when.cron ?? null,
      next: schedule?.nextAt ?? null,
      totals: counts(items),
      rule: r.name,
      when: r.when,
      to: r.to,
      tags: r.tags ?? [],
      nextAt: schedule?.nextAt ?? null,
      skippedAt: schedule?.skippedAt ?? null,
      paused: pauses.find((p) => p.rule === r.name) ?? null,
      queued: items.filter((x) => x.state === "queued").length,
      running: items.filter((x) => x.state === "claimed").length,
    }
  })
  const decode = (x: any) => JSON.parse(String(x.body))
  const tagged = (x: any) => ({ ...x, tags: s.rule(x.rule)?.tags ?? [] })
  const cards = db
    .inState("card", "open")
    .sort((a, b) => b.id - a.id)
    .map(tagged)
  const recentCards = db
    .sql(
      "SELECT body FROM view_rows WHERE space='card' AND json_extract(body,'$.state')<>'open' ORDER BY CAST(k AS INTEGER) DESC LIMIT 20",
    )
    .all()
    .map(decode)
    .map(tagged)
  const events = (filter: string) =>
    db
      .sql(
        "SELECT body FROM view_rows WHERE space='event' AND " +
          filter +
          " ORDER BY CAST(k AS INTEGER) DESC LIMIT 20",
      )
      .all()
      .map(decode)
  const skipped = events("json_array_length(body,'$.paused')>0").map((x) => ({
    ...x.input,
    id: x.id,
    rules: x.paused,
  }))
  const unrouted = events(
    "json_array_length(body,'$.paused')=0 AND json_array_length(body,'$.routed')=0",
  ).map((x) => ({ ...x.input, id: x.id }))
  const totals = {
    ...counts(metrics),
    attention: cards.length,
    events: db.get("counter", "event") ?? 0,
    runs: metrics.length,
    finished: done.length,
    open: cards.length,
    claimed: metrics.filter((r) => r.state === "claimed").length,
  }
  const history = page(s, before, undefined, false)
  if (before === Infinity) {
    const visible = new Set(history.runs.map((x) => x.id))
    for (const state of ["claimed", "unknown", "queued"])
      for (const r of db.inState("run", state)) {
        if (!visible.has(r.id)) history.runs.push(publicRun(r, s.rule(r.rule)?.tags))
      }
    history.runs.sort((a, b) => b.id - a.id)
  }
  return {
    seq: db.seq(),
    totals,
    cards,
    recentCards,
    agents,
    channels,
    sources,
    lines,
    pauses,
    skipped,
    elsewhere: c.elsewhere.map((r: any) => ({
      ...r,
      id: r.name,
      agent: r.to,
      every: r.cron,
      next: r.cron ? nextCron(r.cron, timezone, now) : null,
    })),
    ...history,
    unrouted,
    spending,
    timers: before === Infinity ? db.all("timer").sort((a, b) => a.at.localeCompare(b.at)) : [],
    now,
    timezone,
  }
}
