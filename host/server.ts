import { explain } from "../kernel/timeline.ts"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { randomBytes } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"
import { check, HttpError, str, obj } from "../protocol/validate.ts"
import { grant, hash, revoke, same } from "../kernel/credentials.ts"
import type { Scheduler } from "../kernel/scheduler.ts"
import { cardPage } from "../kernel/card-page.ts"
import { outcome, page, snapshot } from "../kernel/query.ts"
import { translate } from "./plugins.ts"
const now = () => new Date().toISOString()
function json(res: ServerResponse, data: any, status = 200) {
  if (!res.destroyed)
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(data))
}
async function bodyOf(req: IncomingMessage) {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    total += chunk.length
    if (total > 1048576) {
      req.resume()
      throw new HttpError(413, "请求超过 1 MiB")
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}
function integer(v: string | null, fallback: number, min = 0) {
  if (v === null) return fallback
  check(/^\d+$/.test(v) && Number.isSafeInteger(Number(v)) && Number(v) >= min, "无效数字")
  return Number(v)
}
export function httpServer(s: Scheduler, home: string, version: string) {
  const db = s.db
  async function serve(req: IncomingMessage, res: ServerResponse) {
    res.setHeader("Cache-Control", "no-store")
    res.setHeader("X-Content-Type-Options", "nosniff")
    const url = new URL(req.url ?? "/", "http://localhost"),
      q = url.searchParams
    const path = url.pathname,
      parts = path.split("/").slice(1).map(decodeURIComponent)
    const [v, area, param, op] = parts
    const get = req.method === "GET",
      post = req.method === "POST",
      del = req.method === "DELETE"
    if (get && path === "/healthz") return json(res, { ok: true, commit: version })
    const raw = post ? await bodyOf(req) : Buffer.alloc(0)
    const token = req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1] ?? ""
    const digest = hash(token)
    function auth(...roles: string[]) {
      const a = db.get("auth", digest)
      check(a, "未授权", 401)
      check(roles.includes(a.role), "权限不足", 403)
      return a
    }
    const tx = (kind: string, info: any, f: () => any) => {
      const stamp = now()
      s.tick(stamp)
      return s.change(kind, info, f, stamp)
    }
    const n = Number(param)
    const short = v === "c" && parts.length === 2 && /^(\d+)_([a-zA-Z0-9_-]+)$/.exec(area)
    if (((v === "card" && parts.length === 3) || short) && (get || post)) {
      const c = db.get("card", short ? short[1] : area)
      check(
        c && same(short ? short[2] : param, s.cardToken(c)) && Date.now() - Date.parse(c.at) < 604800000,
        "回答链接无效或已过期",
        403,
      )
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      )
      res.setHeader("Referrer-Policy", "no-referrer")
      if (post) {
        const form = new URLSearchParams(raw.toString())
        const data = form.has("choice")
          ? { choice: integer(form.get("choice"), -1) }
          : { text: form.get("text") }
        tx("answer", { card: c.id, by: "link", run: c.run }, () => s.answer(c.id, data, "link"))
        res.writeHead(303, { Location: path }).end()
        return
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(cardPage(c))
      return
    }
    check(v === "v1" && parts.length <= 4, "未知路径", 404)
    if (post && area === "in" && param && !op) {
      const adapter = s.cfg.sources[param]?.adapter
      check(adapter, "来源未注册", 404)
      const events = await translate(home, adapter, param, req.headers, raw)
      return json(
        res,
        tx("webhook", { source: param, count: events.length }, () => ({
          events: events.map((e) => s.receive(param, e)),
        })),
      )
    }
    let b: any = {}
    if (raw.length) {
      try {
        b = JSON.parse(raw.toString())
      } catch {
        throw new HttpError(400, "JSON 无效")
      }
    }
    obj(b)
    if (post && area === "runs" && ["started", "result"].includes(op)) {
      const data = op === "started" ? { session: b.session } : { result: b }
      return json(
        res,
        tx(op, { run: n, ...data }, () => s.submit(n, token, op, b)),
      )
    }
    if (post && path === "/v1/events") {
      const a = auth("source")
      const info: any = { source: a.name, event: b }
      return json(
        res,
        tx("event", info, () => {
          s.heartbeat("source", a.name)
          const data = s.receive(a.name, b)
          info.id = data.event
          return data
        }),
      )
    }
    if (get && area === "events" && param && parts.length === 3 && /^[1-9]\d*$/.test(param))
      return json(res, outcome(s, n, auth("source").name))
    if (post && path === "/v1/tell") {
      const { name, role } = auth("worker", "source")
      return json(
        res,
        tx("tell", { name, role, task: b.task }, () => s.tell(role, name, b)),
      )
    }
    if (get && (path === "/v1/work" || path === "/v1/cards/next")) {
      const work = area === "work",
        role = work ? "worker" : "channel"
      const { name } = auth(role),
        claim = q.get("claim") ?? ""
      if (work) str(claim, "claim", 200)
      const running = (q.get("running") ?? "")
        .split(",")
        .filter(Boolean)
        .map((x) => integer(x, 0, 1))
      const capacity = integer(q.get("capacity"), 1)
      const deadline = Date.now() + Math.min(integer(q.get("wait"), 0), 60) * 1000
      let seq = -1,
        wakeAt = 0
      while (!res.destroyed) {
        auth(role)
        if (seq !== db.seq() || Date.now() >= wakeAt) {
          const info: any = work ? { worker: name } : { channel: name }
          const result = tx(work ? "claim" : "delivery", info, () => {
            const x: any = work ? s.work(name, claim, running, capacity) : s.nextCard(name)
            if (x.job) Object.assign(info, { run: x.job.run, rule: x.job.rule.name, attempt: x.job.attempt })
            if (x.card) info.card = x.card.id
            return x
          })
          seq = db.seq()
          wakeAt = deadline
          for (const row of work ? db.inState("run", "queued") : db.inState("delivery", "pending")) {
            const due = Date.parse(work ? row.retryAt : row.next)
            if (due > Date.parse(db.at)) wakeAt = Math.min(wakeAt, due)
          }
          if (result.job || result.card || result.cancel?.length || Date.now() >= deadline)
            return json(res, result)
        }
        await sleep(120)
      }
      return
    }
    if (post && area === "cards" && op) {
      const a = auth("owner", "channel")
      const info = { card: n, run: db.get("card", n)?.run, by: a.name }
      if (a.role === "channel")
        return json(
          res,
          tx(op, info, () => s.delivery(a.name, n, op, b)),
        )
      check(["answer", "resolve"].includes(op), "未知操作", 404)
      return json(
        res,
        tx(op, info, () => s.answer(n, b, a.name, op === "resolve")),
      )
    }
    const owner = auth("owner").name
    const before = integer(q.get("before"), Infinity, 1)
    if (get && path === "/v1/state") return json(res, snapshot(s, now(), before))
    if (get && path === "/v1/runs")
      return json(
        res,
        page(s, before, q.get("rule") ?? undefined, true, Math.min(integer(q.get("limit"), 20, 1), 500)),
      )
    if (get && area === "runs" && op === "why") {
      check(db.get("run", n), "未知轮次", 404)
      return json(res, explain(db, n))
    }
    if (post && area === "runs" && op === "cancel")
      return json(
        res,
        tx("cancel", { run: n, by: owner }, () => s.cancel(n)),
      )
    if (post && area === "rules" && op)
      return json(
        res,
        tx(op, { rule: param, by: owner, ...{ details: b } }, () => s.control(param, op, b, owner)),
      )
    if (get && path === "/v1/keys")
      return json(res, {
        keys: db.all("key").map(({ role, name, createdAt }) => ({ role, name, createdAt })),
      })
    if (post && path === "/v1/keys") {
      const key = randomBytes(32).toString("base64url")
      const { role, name } = b
      tx("grant", { role, name }, () => grant(db, role, name, key))
      return json(res, { role, name, key })
    }
    if (del && area === "keys" && op)
      return json(res, {
        ok: true,
        changed: tx("revoke", { role: param, name: op }, () => revoke(db, param, op)),
      })
    if (get && path === "/v1/stream") {
      let after = integer(q.get("after") ?? String(req.headers["last-event-id"] ?? 0), 0)
      res.writeHead(200, { "Content-Type": "text/event-stream", "X-Accel-Buffering": "no" })
      res.write(": CyclePilot\n\n")
      let pulse = Date.now()
      while (!res.destroyed && db.get("auth", digest)) {
        if (!res.writableNeedDrain) {
          for (const f of db.facts(after, 256)) {
            after = f.seq
            if (!res.write("id: " + after + "\nevent: fact\ndata: " + JSON.stringify(f) + "\n\n")) break
          }
          if (Date.now() - pulse >= 15000) {
            res.write(": ping\n\n")
            pulse = Date.now()
          }
        }
        await sleep(200)
      }
      res.end()
      return
    }
    throw new HttpError(404, "未知请求")
  }
  const server = createServer((req, res) => {
    serve(req, res).catch((err) => {
      if (res.headersSent || res.destroyed) {
        res.end()
        return
      }
      const status = err.status ?? (err instanceof URIError ? 400 : 500)
      if (status === 500) console.error("[CyclePilot]", err.message)
      json(res, { error: status === 500 ? "中台处理异常" : err.message }, status)
    })
  })
  server.requestTimeout = 30000
  return server
}
