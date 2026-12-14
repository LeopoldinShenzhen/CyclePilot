import { Ledger, keyOf, type Row } from "./store.ts"
import { matches, pattern } from "../protocol/rules.ts"
import { askInput, check, dateTime, eventInput, obj, resultInput, str } from "../protocol/validate.ts"
import { nextCron, lastCron } from "./cron.ts"
import { sign, hash, same } from "./credentials.ts"
const plus = (at: string, ms: number) => new Date(Date.parse(at) + ms).toISOString()
const ids = (r: any) => [
  ...new Set<string>([
    ...r.events.filter((e: any) => !e.trigger).map((e: any) => e.id),
    ...[...r.answers, ...r.timers].flatMap((v: any) => v.events ?? []),
  ]),
]
const routeKey = (r: any) => keyOf(r.rule, r.lane)
const active = (db: Ledger) => [...db.inState("run", "claimed"), ...db.inState("run", "unknown")]
const order = (a: any, b: any) => a.id - b.id
export class Scheduler {
  db: Ledger
  secret: Buffer
  publicUrl: string
  constructor(db: Ledger, secret: Buffer, publicUrl = "") {
    this.db = db
    this.secret = secret
    this.publicUrl = publicUrl
  }
  get now() {
    return this.db.at
  }
  get cfg() {
    return (
      this.db.get("settings", "rules") ?? {
        agents: {},
        sources: {},
        rules: [],
        channels: {},
        elsewhere: [],
        timezone: "UTC",
      }
    )
  }
  rule(name: string) {
    const cfg = this.cfg
    return [...cfg.rules, ...cfg.elsewhere].find((r) => r.name === name)
  }
  change(kind: string, info: Row, action: () => any, at: string) {
    return this.db.transaction(at, kind, info, action)
  }
  configure(cfg: any, at: string) {
    const db = this.db
    this.change(
      "rules",
      { names: cfg.rules.map((r: any) => r.name) },
      () => {
        const prior = this.cfg
        if (
          JSON.stringify(prior) === JSON.stringify(cfg) &&
          db.get("settings", "rules") &&
          !db.inState("card", "open").some((c) => !c.rule && c.key === "config-error")
        )
          return
        const revision = db.seq() + 1
        db.set("settings", "rules", cfg)
        db.set("settings", "revision", revision)
        for (const item of db.all("schedule"))
          if (!cfg.rules.some((r: any) => r.name === item.name && r.when.cron))
            db.set("schedule", item.name, undefined)
        for (const rule of cfg.rules) {
          const cron = rule.when.cron
          if (!cron) continue
          const prev = db.get("schedule", rule.name)
          if (!prev || prev.cron !== cron || cfg.timezone !== prior.timezone)
            db.set("schedule", rule.name, { name: rule.name, cron, nextAt: nextCron(cron, cfg.timezone, at) })
        }
        for (const r of db.inState("run", "queued"))
          if (!this.rule(r.rule)) this.finish(r, "cancelled", "规则已删除")
        for (const c of db.inState("card", "open"))
          if (c.key === "config-error" && !c.rule)
            this.updateCard(c, { state: "closed", result: "配置已恢复" })
      },
      at,
    )
  }
  private continuation(rule: any, lane: string, data: any, hops: number) {
    const db = this.db
    const id = db.next("event")
    const { answer, timer } = data
    const source = data.source ?? rule?.when?.source ?? rule?.source ?? "cron"
    const event = {
      id,
      hops,
      internal: true,
      paused: [],
      replayed: [],
      routed: rule ? [rule.name] : [],
      runs: [],
      input: {
        source,
        sourceName: this.cfg.sources[source]?.name ?? source,
        receivedAt: this.now,
        subject: lane,
        id: answer ? "card:" + answer.card : "timer:" + id,
        type: answer ? "card.answered" : "timer.due",
        trigger: answer ? "answer" : "timer",
        summary: answer?.title ?? timer?.about ?? "",
      },
    }
    const next = rule ? this.enqueue(rule, lane, { ...data, event }, hops) : null
    db.set("event", id, event)
    return next
  }
  enqueue(rule: any, lane: string, data: any, hops = 0) {
    const db = this.db
    const key = keyOf(rule.name, lane),
      prev = db.get("queued", key)
    const r = prev ? db.get("run", prev) : null
    const item = r ?? {
      id: db.next("run"),
      rule: rule.name,
      lane,
      state: "queued",
      createdAt: this.now,
      attempts: 0,
      events: [],
      eventIds: [],
      answers: [],
      timers: [],
      hops: 0,
      agent: rule.to,
      session: null,
      revisions: [],
      revision: db.get("settings", "revision"),
      finishedAt: null,
      summary: null,
      error: null,
    }
    if (data.event) {
      item.events.push(data.event.input)
      item.eventIds.push(data.event.id)
      data.event.runs.push(item.id)
    }
    if (data.answer) item.answers.push(data.answer)
    if (data.timer) item.timers.push(data.timer)
    if (data.session && !item.session) {
      item.session = data.session
      item.sessionAgent = data.agent
    }
    item.hops = Math.max(hops, item.hops)
    if (data.manual) {
      item.manual = true
      item.retryAt = null
    }
    db.set("queued", key, item.id)
    return db.set("run", item.id, item)
  }
  receive(source: string, input: any, hops = 0, only?: any, manual = false, internal = false) {
    eventInput(input)
    const db = this.db,
      k = keyOf(source, input.id),
      old = db.get("duplicate", k)
    if (old) return { event: old, duplicate: true, routed: db.get("event", old).routed }
    const cfg = this.cfg
    const e: any = {
      id: db.next("event"),
      input: { ...input, source, sourceName: cfg.sources[source]?.name ?? source, receivedAt: this.now },
      runs: [],
      routed: [],
      paused: [],
      replayed: [],
      internal: internal || manual || !!only || hops > 0,
      hops,
    }
    if (hops > 8) this.card({ title: "事件链已暂停", text: "超过 8 跳，请检查派发规则", key: "hops" })
    else
      for (const r of only ? [only] : cfg.rules.filter((r: any) => matches(r, source, input.type))) {
        if (db.get("pause", r.name) && !manual) {
          e.paused.push(r.name)
          continue
        }
        this.enqueue(r, r.parallel ? (input.subject ?? "") : "", { event: e, manual }, hops)
        e.routed.push(r.name)
      }
    db.set("duplicate", k, e.id)
    db.set("event", e.id, e)
    return {
      event: e.id,
      duplicate: false,
      routed: e.routed,
      ...(e.paused.length ? { paused: e.paused } : {}),
    }
  }
  skipped(rule: string, since: string) {
    return this.db
      .all("event")
      .filter((e) => e.paused.includes(rule) && e.input.receivedAt >= since && !e.replayed.includes(rule))
      .sort(order)
  }
  pauseInfo(p: any) {
    if (!p) return null
    const events = this.skipped(p.rule, p.since)
    return {
      ...p,
      skipped: this.rule(p.rule)?.when?.cron
        ? null
        : {
            count: events.length,
            events: events
              .slice(-20)
              .reverse()
              .map((e) => ({ ...e.input, id: e.id, rules: e.paused })),
          },
    }
  }
  control(name: string, op: string, b: any, by: string) {
    const db = this.db,
      rule = this.rule(name),
      p = db.get("pause", name)
    check(rule || (p && op === "resume"), "没有这条规则 " + name, 404)
    check(!rule || rule.when, "外部任务不能调度")
    if (op === "pause") {
      obj(b, "reason until")
      str(b.reason, "reason", 1000, true)
      const until = b.until ? dateTime(b.until) : null
      check(!until || until > this.now, "结束时间已过")
      const next = { rule: name, by, since: p?.since ?? this.now, until, reason: b.reason ?? null }
      const changed = !p || next.reason !== p.reason || next.until !== p.until
      if (changed) db.set("pause", name, next)
      return { rule: name, changed, paused: this.pauseInfo(changed ? next : p) }
    }
    if (op === "resume") {
      check(!Object.keys(b).length, "不支持参数")
      if (p) db.set("pause", name, undefined)
      return { rule: name, changed: !!p, paused: this.pauseInfo(p) }
    }
    if (op === "replay") {
      obj(b, "since")
      check(!p, "请先恢复规则", 409)
      const items = this.skipped(name, dateTime(b.since)),
        runs = new Set()
      for (const e of items) {
        runs.add(this.enqueue(rule, rule.parallel ? (e.input.subject ?? "") : "", { event: e }, e.hops).id)
        e.replayed.push(name)
        db.set("event", e.id, e)
      }
      return { events: items.map((e) => e.id), runs: [...runs] }
    }
    check(op === "run", "未知操作", 404)
    obj(b, "subject reason")
    check(!p, "请先恢复规则", 409)
    const { event } = this.receive(
      "manual",
      { type: "run.manual", id: "manual-" + (db.seq() + 1), subject: b.subject, summary: b.reason },
      0,
      rule,
      true,
    )
    return { event, run: db.get("event", event).runs[0] }
  }
  tick(at: string) {
    const db = this.db
    const due = (s: string, key: string) => db.all(s).filter((x) => x[key] && x[key] <= at)
    const schedules = due("schedule", "nextAt"),
      timers = due("timer", "at"),
      pauses = due("pause", "until"),
      limits = due("limit", "until")
    const claimed = db.inState("run", "claimed")
    const stale = claimed.filter((r) => plus(r.seenAt, 300000) <= at && this.reachable(r.worker, at))
    const offline = this.offline([...claimed, ...db.inState("run", "queued")], at)
    if (!(schedules.length + timers.length + pauses.length + limits.length + stale.length + offline.size))
      return
    this.change(
      "tick",
      {},
      () => {
        for (const s of schedules) {
          const rule = this.rule(s.name),
            time = lastCron(s.cron, this.cfg.timezone, at),
            p = db.get("pause", s.name)
          if (p && (!p.until || time < p.until)) s.skippedAt = time
          else {
            if (p) db.set("pause", s.name, undefined)
            this.receive("cron", { type: "cron.tick", id: hash(keyOf(time, s.name)) }, 0, rule)
          }
          s.nextAt = nextCron(s.cron, this.cfg.timezone, at)
          db.set("schedule", s.name, s)
        }
        for (const p of pauses) db.set("pause", p.rule, undefined)
        for (const t of timers) {
          const rule = this.rule(t.rule)
          if (rule)
            this.continuation(
              rule,
              t.lane,
              {
                source: t.source,
                timer: { key: t.key, about: t.about, at: t.at, events: t.events },
                session: t.session,
                agent: t.agent,
              },
              t.hops,
            )
          db.set("timer", keyOf(t.rule, t.lane, t.key), undefined)
        }
        for (const a of limits) this.clearLimit(a.agent)
        for (const r of stale) this.lost(r)
        for (const [worker, last] of offline) {
          const c = this.card({
            title: "接单程序没连上",
            text: worker + " 有工作等待处理，已超过 10 分钟没有连接",
            key: "offline:" + worker,
          })
          db.set("outage", worker, { last, card: c.card })
        }
      },
      at,
    )
  }
  clearLimit(agent: string) {
    const db = this.db,
      l = db.get("limit", agent)
    if (!l) return
    db.set("limit", agent, undefined)
    for (const c of db.inState("card", "open"))
      if (!c.rule && c.key === "limit-" + l.until && !db.all("limit").some((x) => x.until === l.until))
        this.updateCard(c, { state: "closed", result: "额度已恢复" })
  }

  private reachable(worker: string, at: string) {
    const stamp = this.db.get("online", keyOf("worker", worker))?.seenAt
    return stamp && plus(stamp, 180000) >= at
  }
  private target(r: any, rule: any, agents: any) {
    const path: string[] = []
    for (let id = rule.to; id && !path.includes(id); id = agents[id]?.fallback) path.push(id)
    const free = (id: string) => !this.db.get("limit", id)
    if (r.sessionAgent && path.includes(r.sessionAgent) && free(r.sessionAgent)) return r.sessionAgent
    return path.find(free) ?? (r.manual ? rule.to : null)
  }
  private offline(work: any[], at: string) {
    const absent = new Map<string, number>()
    if (!work.length) return absent
    const cfg = this.cfg
    for (const r of work) {
      let worker = r.worker
      if (r.state === "queued") {
        const rule = [...cfg.rules, ...cfg.elsewhere].find((x) => x.name === r.rule)
        if (!rule || this.db.get("pause", r.rule) || r.retryAt > at) continue
        worker = cfg.agents[this.target(r, rule, cfg.agents)]?.worker
      }
      if (!worker) continue
      const seen = this.db.get("online", keyOf("worker", worker))?.seenAt
      const outage = this.db.get("outage", worker)
      if (
        (outage?.last ?? 0) >= r.id ||
        (seen && plus(seen, 600000) > at) ||
        (!seen && plus(r.createdAt, 600000) > at)
      )
        continue
      absent.set(worker, Math.max(absent.get(worker) ?? 0, r.id))
    }
    return absent
  }
  private lost(r: any) {
    r.state = "unknown"
    r.stopping = false
    this.db.set("run", r.id, r)
    this.card(
      {
        automatic: true,
        key: "run:" + r.id + ":unknown",
        title: "执行结果待确认",
        text: r.worker + " 仍在线，已超过 5 分钟没有报告第 " + r.id + " 轮。请核实执行结果。",
      },
      r,
    )
  }
  heartbeat(role: string, name: string) {
    const k = keyOf(role, name),
      old = this.db.get("online", k)
    if (role === "worker") {
      const outage = this.db.get("outage", name)
      if (outage) {
        const card = this.db.get("card", outage.card)
        if (card?.state === "open") this.updateCard(card, { state: "closed", result: "已重新连接" })
        this.db.set("outage", name, undefined)
      }
    }
    if (!old || old.seenAt > this.now || plus(old.seenAt, 60000) <= this.now)
      this.db.set("online", k, { role, name, seenAt: this.now })
  }
  token(r: any) {
    return sign(this.secret, "run", r.id, r.attempt, r.claim)
  }
  work(worker: string, claim: string, running: number[], capacity: number) {
    const db = this.db,
      cfg = this.cfg,
      busy = db.inState("run", "claimed")
    this.heartbeat("worker", worker)
    const cancel: number[] = []
    for (const id of running) {
      const r = db.get("run", id)
      if (!r || r.worker !== worker || r.finishedAt || r.state === "queued" || r.stopping) cancel.push(id)
      else if (r.state === "claimed" && (r.seenAt > this.now || plus(r.seenAt, 60000) <= this.now)) {
        r.seenAt = this.now
        r.state = "claimed"
        db.set("run", id, r)
      }
    }
    for (const r of busy) {
      if (
        r.worker === worker &&
        !running.includes(r.id) &&
        r.claim !== claim &&
        plus(r.seenAt, 300000) <= this.now
      )
        this.lost(r)
    }
    const prior = busy.find((r) => r.worker === worker && r.claim === claim)
    if (prior) return { job: { ...prior.job, token: this.token(prior) }, cancel }
    if (capacity <= 0 || cancel.length || db.get("claim", keyOf(worker, claim))) return { job: null, cancel }
    const rules = new Map<string, any>([...cfg.rules, ...cfg.elsewhere].map((r: any) => [r.name, r]))
    const group = (name: string) => rules.get(name)?.group ?? name
    for (const r of db.inState("run", "queued").sort(order)) {
      const rule = rules.get(r.rule)
      if (!rule || db.get("pause", r.rule) || r.retryAt > this.now) continue
      if (busy.some((x) => x.state === "claimed" && routeKey(x) === routeKey(r))) continue
      if (
        busy.filter((x) => x.state === "claimed" && group(x.rule) === group(r.rule)).length >=
        (rule.parallel ?? 1)
      )
        continue
      if (
        rule.maxActive &&
        busy.filter((x) => x.state === "claimed" && x.rule === r.rule).length >= rule.maxActive
      )
        continue
      const id = this.target(r, rule, cfg.agents)
      const a = cfg.agents[id]
      if (
        !a ||
        a.worker !== worker ||
        (a.maxActive && busy.filter((x) => x.state === "claimed" && x.agent === id).length >= a.maxActive)
      )
        continue
      const last = db.get("last", routeKey(r))
      let session =
        r.sessionAgent === id ? r.session : rule.resume && last?.agent === id ? last.session : null
      if (session && active(db).some((x) => x.session === session && x.agent === id)) session = null
      const sourceSet = new Set(r.events.map((e: any) => e.source))
      const source = sourceSet.size > 1 ? null : (r.events[0]?.source ?? rule.when?.source ?? rule.source)
      const open = db
        .inState("card", "open")
        .filter(
          (c) =>
            c.rule &&
            group(c.rule) === group(r.rule) &&
            source &&
            c.source !== null &&
            (c.source ?? rules.get(c.rule)?.when?.source) === source,
        )
        .map((c) => ({ card: c.id, title: c.title, text: c.text, at: c.at }))
      const decided = db.get("decided", routeKey(r)) ?? []
      const waiting = db
        .all("timer")
        .filter((t) => routeKey(t) === routeKey(r))
        .map(({ key, at, about, events }) => ({ key, at, about, events }))
      const { name, cwd, skill, prompt, title, tags, emits } = rule
      const context = { events: r.events, answers: r.answers, timers: r.timers, waiting, open, decided, tags }
      const job = {
        run: r.id,
        attempt: r.attempts + 1,
        agent: { name: id, use: id, access: "edit", ...a, id },
        rule: { name, cwd, skill, prompt, title, emits },
        session: session ?? null,
        askFirst: cfg.askFirst ?? [
          "删数据",
          "停服",
          "付费",
          "发送外部消息",
          "改变项目目标",
          "管理密钥",
          "调整权限",
        ],
        context,
      }
      Object.assign(r, {
        session: job.session,
        sessionAgent: id,
        state: "claimed",
        claim,
        retryAt: null,
        worker,
        agent: id,
        attempt: job.attempt,
        startedAt: this.now,
        seenAt: this.now,
        job,
      })
      r.revisions.push(db.get("settings", "revision"))
      db.set("run", r.id, r)
      db.set("claim", keyOf(worker, claim), r.id)
      db.set("queued", routeKey(r), undefined)
      return { job: { ...db.get("run", r.id).job, token: this.token(r) }, cancel }
    }
    return { job: null, cancel }
  }
  finish(r: any, state: string, summary: string) {
    const db = this.db,
      k = routeKey(r)
    if (db.get("queued", k) === r.id) db.set("queued", k, undefined)
    delete r.job
    Object.assign(r, { state, summary, finishedAt: this.now, stopping: false })
    db.set("run", r.id, r)
    const last = db.get("last", k)
    if (!last?.run || last.run <= r.id)
      db.set("last", k, { run: r.id, agent: r.agent, session: state === "cancelled" ? null : r.session })
    for (const c of db.inState("card", "open")) {
      if (c.run === r.id && ["run:" + r.id + ":unknown", "run:" + r.id + ":failing"].includes(c.key))
        this.updateCard(c, { state: "closed", result: summary || state })
    }
    if (state === "cancelled") return
    for (const a of r.answers) {
      const c = db.get("card", a.card)
      if (c?.state === "answered") this.updateCard(c, { state: "closed", result: summary || state })
    }
  }
  cancel(id: number) {
    const r = this.db.get("run", id)
    check(r, "轮次不存在", 404)
    check(!r.finishedAt, "轮次已结束")
    if (!r.finishedAt) {
      if (r.state === "claimed") {
        r.stopping = true
        this.db.set("run", id, r)
      } else this.finish(r, "cancelled", "已停止")
    }
    return { ok: true, state: r.state, eventCount: r.events.length }
  }
  retry(r: any) {
    const db = this.db,
      k = routeKey(r),
      other = db.get("queued", k)
    if (other && other !== r.id) {
      const q = db.get("run", other)
      for (const key of ["events", "eventIds", "answers", "timers"]) r[key].push(...q[key])
      for (const i of q.eventIds) {
        const e = db.get("event", i)
        e.runs = e.runs.map((n: number) => (n === q.id ? r.id : n))
        db.set("event", i, e)
      }
      if (q.answers.length && q.session && !r.job?.context.answers?.length) {
        r.session = q.session
        r.sessionAgent = q.sessionAgent
      }
      r.hops = Math.max(q.hops, r.hops)
      db.set("run", other, undefined)
    }
    delete r.job
    r.state = "queued"
    r.manual = false
    db.set("run", r.id, r)
    db.set("queued", k, r.id)
  }
  submit(id: number, token: string, op: string, b: any) {
    const db = this.db,
      r = db.get("run", id)
    const receipt = hash(token),
      old = db.get("receipt", receipt),
      signature = hash(JSON.stringify(b))
    if (old && op === "result" && old.id === id) {
      check(signature === old.signature, "同轮回执不一致", 409)
      return { ...old.answer, duplicate: true }
    }
    check(r && r.attempt && same(token, this.token(r)), "本轮凭据无效", 403)
    check(["claimed", "unknown"].includes(r.state), "已结束", 409)
    this.heartbeat("worker", r.worker)
    if (op === "started") {
      obj(b, "session link")
      str(b.session, "session", 500, true)
      str(b.link, "link", 500, true)
      if (b.session) r.session = b.session
      if (b.link) r.link = b.link
      db.set("run", id, r)
      return { ok: true }
    }
    resultInput(b)
    const rule = this.rule(r.rule),
      rejected: any[] = []
    if (b.session) r.session = b.session
    if (b.link) r.link = b.link
    if (b.usage) {
      r.usage ??= {}
      for (const [key, n] of Object.entries<number>(b.usage))
        if (n != null) r.usage[key] = (r.usage[key] ?? 0) + n
    }
    const summary = b.summary ?? b.error ?? ""
    if (b.outcome === "failed") {
      for (const field of ["ask", "resolve", "later", "events"])
        for (const item of b[field] ?? [])
          rejected.push({
            what: item.title ?? item.key ?? item.id ?? field,
            card: item.card,
            reason: "失败轮次仅处理通知",
          })
      r.attempts++
      r.error = b.error ?? summary
      if (r.attempts >= 10 || r.stopping || !rule) {
        const stopping = r.stopping
        this.finish(
          r,
          "cancelled",
          stopping ? r.error || "已停止" : !rule ? "规则已删除" : "连续失败 10 次，不再自动重试 " + r.error,
        )
        if (!stopping && r.attempts >= 10) this.card({ title: "自动重试已停止", text: r.error }, r)
      } else {
        const until = b.limitedUntil ? dateTime(b.limitedUntil) : null
        if (until && until > this.now && until <= plus(this.now, 8 * 86400000)) {
          if ((db.get("limit", r.agent)?.until ?? "") < until) {
            this.clearLimit(r.agent)
            db.set("limit", r.agent, { agent: r.agent, since: this.now, reason: r.error, until })
            this.card({
              title: "用量已达上限",
              text: r.agent + " 预计恢复时间 " + until,
              key: "limit-" + until,
            })
          }
          r.retryAt = null
        } else r.retryAt = plus(this.now, Math.min(3600000, 300000 * 2 ** (r.attempts - 1)))
        this.retry(r)
        if (r.attempts === 3 && !(b.notice ?? []).some((n: any) => !n.fyi))
          this.card(
            {
              automatic: true,
              key: "run:" + id + ":failing",
              title: r.rule + " 已连续失败 3 次",
              text:
                r.error.trim().split(/\r?\n/).at(-1).slice(-120) +
                "\n仍会重试。查看详情 cyclepilot why " +
                id,
            },
            r,
          )
        for (const n of b.notice ?? []) this.card({ ...n, quiet: rule.tell === "never" }, r)
      }
    } else if (b.outcome === "cancelled") {
      this.finish(r, "cancelled", summary || "已停止")
    } else {
      this.clearLimit(r.agent)
      r.error = null
      for (const item of b.resolve ?? []) {
        const c = db.get("card", item.card)
        const origin = c?.rule && this.rule(c.rule)
        if (
          c?.state === "open" &&
          rule &&
          origin &&
          (origin.group ?? origin.name) === (rule.group ?? rule.name) &&
          origin.when?.source === rule.when?.source &&
          r.job.context.open.some((x: any) => x.card === c.id)
        )
          this.updateCard(c, { state: "closed", result: item.reason })
        else rejected.push({ card: item.card, reason: "超出可结案范围" })
      }
      for (const a of b.ask ?? []) this.card(a, r)
      for (const n of b.notice ?? []) this.card({ ...n, quiet: rule?.tell === "never" }, r)
      if (rule?.tell === "always" && b.outcome === "done" && summary)
        this.card({ title: r.rule, text: summary, fyi: true, automatic: true }, r)
      for (const t of b.later ?? []) {
        const k = keyOf(r.rule, r.lane, t.key)
        db.set(
          "timer",
          k,
          t.cancel
            ? undefined
            : {
                ...t,
                at: dateTime(t.at),
                run: r.id,
                source: r.events[0]?.source,
                rule: r.rule,
                lane: r.lane,
                agent: r.agent,
                session: r.session,
                hops: r.hops,
                events: ids(r),
              },
        )
      }
      r.emitted = []
      for (const e of b.events ?? []) {
        const permit = rule?.emits
        if (!permit || !pattern(permit.types, e.type)) {
          rejected.push({ id: e.id, what: e.type, reason: "规则未授权事件" })
          continue
        }
        const result = this.receive(permit.source, e, r.hops + 1)
        if (!result.duplicate) r.emitted.push(e)
        else {
          const before = db.get("event", result.event).input
          if (["type", "summary", "subject", "detail", "link"].some((k) => before[k] !== e[k]))
            rejected.push({ id: e.id, reason: "编号内容冲突" })
        }
      }
      this.finish(r, b.outcome, summary)
    }
    const answer = { rejected }
    db.set("receipt", receipt, { id, signature, answer })
    return answer
  }

  card(a: any, r?: any) {
    const db = this.db,
      cfg = this.cfg,
      rule = r?.rule ?? null,
      lane = r?.lane ?? "",
      kind = a.options ? "ask" : "notice"
    const key = a.key ?? hash(keyOf(a.title, a.text))
    const previous = r?.id && a.fyi && db.get("fyi", keyOf(r.id, key))
    if (previous) return { card: previous, duplicate: true }
    const open = db
      .inState("card", "open")
      .find((c) => c.rule === rule && c.lane === lane && c.key === key && c.kind === kind)
    if (open) return { card: open.id, duplicate: true }
    const id = db.next("card")
    const own = this.rule(rule)?.channels
    const channels = a.quiet ? [] : own?.length ? own : (cfg.defaultChannels ?? Object.keys(cfg.channels))
    if (r?.id && a.fyi) db.set("fyi", keyOf(r.id, key), id)
    const sources = new Set<string>(r?.events?.map((e: any) => e.source))
    const source =
      a.automatic || sources.size > 1
        ? null
        : (r?.events?.[0]?.source ?? this.rule(rule)?.when?.source ?? this.rule(rule)?.source)
    db.set("card", id, {
      ...a,
      id,
      key,
      rule,
      lane,
      kind,
      version: 1,
      text: a.text ?? "",
      source,
      createdAt: this.now,
      closedAt: a.fyi ? this.now : null,
      state: a.fyi ? "closed" : "open",
      at: this.now,
      choice: null,
      answer: null,
      by: null,
      result: null,
      channels,
      run: r?.id,
      agent: r?.agent,
      session: r?.session,
      hops: r?.hops ?? 0,
      events: r?.events ? ids(r) : [],
    })
    for (const channel of channels)
      db.set("delivery", keyOf(channel, id), {
        channel,
        card: id,
        version: 0,
        ref: null,
        tries: 0,
        state: "pending",
      })
    return { card: id, duplicate: false }
  }
  tell(role: string, name: string, b: any) {
    obj(b, "task key text ask")
    const task = this.cfg.elsewhere.find((x: any) => x.name === b.task)
    if (b.task)
      check(
        task && (role === "worker" ? this.cfg.agents[task.to]?.worker === name : task.source === name),
        "任务未授权",
        403,
      )
    else check(role === "source", "缺少外部任务", 403)
    const r = task ? { rule: task.name } : undefined
    if (b.ask) {
      check(task?.cwd, "外部任务缺少 cwd")
      askInput(b.ask)
      return this.card(b.ask, r)
    }
    str(b.key, "key", 200)
    str(b.text, "text", 8000)
    const k = keyOf(role, name, b.task, b.key),
      old = this.db.get("tell", k)
    if (old) {
      const card = this.db.get("card", old)
      if (card.channels.some((c: string) => this.db.get("delivery", keyOf(c, old))?.givenUp)) {
        this.updateCard(card, { text: b.text, at: this.now, closedAt: this.now })
        return { card: old, duplicate: false }
      }
      return { card: old, duplicate: true }
    }
    const result = this.card({ title: b.task ?? name, text: b.text, key: b.key, fyi: true }, r)
    this.db.set("tell", k, result.card)
    return result
  }
  updateCard(c: any, changes: Row) {
    Object.assign(c, changes)
    if (changes.state === "closed") c.closedAt = this.now
    c.version++
    this.db.set("card", c.id, c)
    for (const channel of c.channels) {
      const k = keyOf(channel, c.id),
        d = this.db.get("delivery", k)
      if (d)
        this.db.set("delivery", k, {
          ...d,
          tries: 0,
          sends: 0,
          next: null,
          first: null,
          error: null,
          givenUp: false,
          state: "pending",
        })
    }
  }
  answer(id: number, b: any, by: string, resolve = false) {
    const db = this.db,
      c = db.get("card", id)
    check(c, "没有这张卡片", 404)
    str(by, "by", 500)
    if (b.by !== undefined) str(b.by, "by", 500)
    if (b.ref !== undefined) str(b.ref, "ref", 500)
    if (c.state !== "open") return { ok: true, changed: false, state: c.state }
    if (resolve || c.kind !== "ask") {
      obj(b, resolve ? "reason" : "text choice by ref")
      str(b.text, "text", 4000, true)
      if (resolve) str(b.reason, "reason")
      this.updateCard(c, { state: "closed", by, result: b.reason ?? b.text ?? "已处理" })
      return { ok: true, changed: true }
    }
    obj(b, "choice text by ref")
    const choice = b.choice ?? null
    if (choice === null) str(b.text, "text", 4000)
    else check(Number.isInteger(choice) && choice >= 0 && choice < c.options.length, "选项越界")
    str(b.text, "text", 4000, true)
    const rule = this.rule(c.rule)

    const chosen = choice === null ? b.text : c.options[choice]
    const answer = {
      card: id,
      title: c.title,
      options: c.options,
      choice,
      chosen,
      text: b.text ?? null,
      about: c.about,
      by,
      at: this.now,
      events: c.events,
    }
    this.updateCard(c, { state: "answered", by, choice, answer: chosen, answeredAt: this.now })
    const key = routeKey(c)
    db.set("decided", key, [
      ...(db.get("decided", key) ?? []).slice(-29),
      { card: id, title: c.title, choice: chosen, at: this.now },
    ])
    const run = this.continuation(
      rule,
      c.lane,
      { answer, source: c.source, agent: c.agent, session: c.session },
      c.hops,
    )
    if (!run) return { ok: true, changed: true, state: c.state }
    return { ok: true, changed: true, state: c.state, run: run.id }
  }
  cardToken(c: any) {
    return sign(this.secret, "card", c.id, c.at)
  }
  nextCard(channel: string) {
    const db = this.db
    this.heartbeat("channel", channel)
    for (const d of db
      .inState("delivery", "pending")
      .filter((x) => x.channel === channel)
      .sort((a, b) => a.card - b.card)) {
      if (d.next && d.next > this.now) continue
      const c = db.get("card", d.card)
      const key = keyOf(channel, c.id)
      if (!d.version && c.state !== "open" && (!c.fyi || plus(c.at, 86400000) < this.now)) {
        db.set("delivery", key, { ...d, state: "skipped" })
        continue
      }
      if ((d.sends ?? 0) >= 9 || (d.first && plus(d.first, 58 * 60000) <= this.now)) {
        db.set("delivery", key, { ...d, state: "failed", givenUp: true, error: d.error || "通道未确认送达" })
        continue
      }
      d.sends = (d.sends ?? 0) + 1
      d.next = plus(this.now, 60000)
      d.first ??= this.now
      d.issued = c.version
      db.set("delivery", key, d)
      const {
        id,
        version,
        kind,
        state,
        title,
        text,
        options,
        recommend,
        choice,
        answer,
        by,
        result,
        rule,
        lane,
        fyi,
      } = c
      const link =
        state === "open" && this.publicUrl && this.cfg.channels[channel]?.links
          ? this.publicUrl + "/c/" + id + "_" + this.cardToken(c)
          : null
      return {
        card: {
          id,
          version,
          kind,
          state,
          title,
          text,
          options: state === "open" ? (options ?? ["已处理"]) : [],
          createdAt: c.createdAt ?? c.at,
          closedAt: c.closedAt ?? null,
          recommend,
          choice,
          answer,
          by,
          result,
          rule,
          lane,
          fyi,
          link,
          ref: d.ref,
        },
      }
    }
    return { card: null }
  }
  delivery(channel: string, id: number, op: string, b: any) {
    const db = this.db,
      k = keyOf(channel, id),
      d = db.get("delivery", k)
    check(d, "卡片未分配", 404)
    if (op === "answer") {
      check(
        d.version && d.ref && d.ref === b.ref && this.cfg.channels[channel]?.answerers?.includes(b.by),
        "回答者或消息编号无效",
        403,
      )
      return this.answer(id, b, b.by)
    }
    check(
      ["failed", "delivered"].includes(op) && Number.isSafeInteger(b.version) && b.version === d.issued,
      "未领取该版本",
      409,
    )
    if (b.version <= d.version) return { ok: true }
    if (op === "failed" && b.version !== db.get("card", id).version) return { ok: true }
    obj(b, op === "failed" ? "version error" : "version ref")
    if (op === "delivered") {
      str(b.ref, "ref", 500, true)
      d.version = b.version
      d.ref = b.ref ?? d.ref ?? null
      d.tries = 0
      d.next = null
      d.error = null
      d.state = db.get("card", id).version === b.version ? "sent" : "pending"
    } else {
      str(b.error, "error")
      d.error = b.error
      d.tries++
      d.next = plus(this.now, Math.min(600000, 60000 * 2 ** (d.tries - 1)))
      if (d.sends >= 9 || plus(d.first ?? this.now, 3600000) <= d.next) {
        d.state = "failed"
        d.givenUp = true
      }
    }
    db.set("delivery", k, d)
    return { ok: true }
  }
}
