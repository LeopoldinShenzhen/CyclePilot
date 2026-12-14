import { test } from "node:test"
import assert from "node:assert/strict"
import { fixture, spec } from "./fixture.ts"
import { explain } from "../kernel/timeline.ts"
import { snapshot, outcome, page } from "../kernel/query.ts"
import { eventInput, resultInput } from "../protocol/validate.ts"
import { schema } from "../protocol/schema.ts"
import { readFileSync } from "node:fs"
import { Ledger } from "../kernel/store.ts"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
const ask = [{ title: "发货方式", text: "确认交付方式", options: ["送货", "自取"] }]
test("the plugin guide and external task API include usable questions", () => {
  for (const page of ["plugins", "protocol"]) {
    const doc = readFileSync(new URL("../docs/" + page + ".md", import.meta.url), "utf8")
    const sample = doc.match(/\{"(?:task":"周报",")?ask":(?:\[)?(\{"title":[^}]*\})/)
    assert.ok(sample, page)
    const item = JSON.parse(sample[1])
    resultInput({ outcome: "done", ask: [item] })
    for (const name of schema.$defs.ask.required) assert.ok(name in item)
  }
  assert.equal(schema.$defs.card.properties.options.minItems, 0)
  assert.equal(schema.$defs.ask.properties.options.minItems, 2)
})
test("trace follows attempts, final session, rejection and answer across schema migration", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "cyclepilot-trace-"))
  const file = join(dir, "data.db")
  const cfg = spec()
  const { db, tx, s, emit, work, result, set, step } = fixture(cfg, file)
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 4 }))
  emit("ticket-1")
  const j = work()
  assert.equal(j.rule.emits.source, "inbox")
  result(j, { outcome: "failed", error: "网络超时" })
  cfg.rules[0].prompt = "PRIVATE-INSTRUCTIONS"
  set(cfg)
  step(300000)
  const second = work()
  for (const session of ["pending", "good"])
    tx(() => s.submit(j.run, second.token, "started", { session, link: "https://example.org/" + session }))
  result(second, {
    ask,
    summary: "已处理",
    events: [
      { id: "skipped", type: "unknown" },
      { id: "sent", type: "task.ok", subject: "else" },
    ],
    later: [{ key: "status", at: "2026-03-01T00:10:00Z", about: "核对库存" }],
  })
  const reply = tx(() => s.answer(1, { choice: 1 }, "本人"))
  const render = (id: number) =>
    explain(db, id)
      .timeline.map((l) => l.text)
      .join("\n")
  const text = render(1)
  for (const expected of [
    "ticket-1",
    "网络超时",
    "已处理",
    "核对库存",
    "https://example.org/good",
    "本人回答「发货方式」：自取",
    "回答后继续：第 " + reply.run + " 轮",
    "没有写可以发 unknown",
    "task.ok",
  ])
    assert.ok(text.includes(expected), text)
  assert.equal(text.match(/规则版本/g)?.length, 2)
  assert.doesNotMatch(text, /pending|PRIVATE-INSTRUCTIONS|undefined/)
  assert.match(render(reply.run), /自取/)
  assert.throws(() => outcome(s, 2, "inbox"))
  const trace = explain(db, 1)
  db.db.exec("DROP TABLE run_log; UPDATE watermark SET version=1")
  db.close()
  const restored = new Ledger(file)
  try {
    assert.deepEqual(explain(restored, 1), trace)
  } finally {
    restored.close()
  }
})
test("a free answer retains the original source and cannot collide with a submitted event", (t) => {
  const { db, s, tx, emit, work, result } = fixture()
  t.after(() => db.close())
  emit("card:1")
  result(work(), { ask })
  const answer = tx(() => s.answer(1, { text: "另约时间" }, "本人"))
  const j = work()
  assert.equal(j.run, answer.run)
  assert.equal(j.context.events[0].type, "card.answered")
  assert.deepEqual(j.context.answers[0].events, ["card:1"])
  assert.equal(emit("card:1").duplicate, true)
  assert.throws(() => outcome(s, 2, "inbox"))
  assert.ok(explain(db, 1).timeline.some((x) => x.text.includes("另约时间")))
})
test("a timer wakeup keeps context and is never labeled a cancellation", (t) => {
  const { db, emit, work, result, step } = fixture()
  t.after(() => db.close())
  emit("first")
  result(work(), {
    session: "original",
    later: [{ key: "review", at: "2026-03-01T00:01:00Z", about: "复核" }],
  })
  step(60000)
  const j = work()
  assert.equal(j.session, "original")
  assert.equal(j.context.events[0].type, "timer.due")
  assert.deepEqual(j.context.timers[0].events, ["first"])
  result(j, { summary: "检查通过" })
  assert.ok(explain(db, j.run).timeline.some((x) => x.kind === "due"))
  assert.ok(!explain(db, 1).timeline.some((x) => x.text.includes("取消复查")))
})
test("midnight, incomplete attribution, partial usage and time windows are independent", (t) => {
  const cfg = spec()
  cfg.timezone = "Asia/Tokyo"
  const { db, s, tx, step, now } = fixture(cfg)
  t.after(() => db.close())
  step(15 * 3600000)
  const at = now()
  tx(() => {
    const r = { state: "done", rule: "notes", agent: "a", startedAt: at, finishedAt: at }
    const rows = [
      { ...r, usage: { input: 7, cost: 0.5 } },
      { ...r, finishedAt: "2026-03-01T14:59:59.999Z" },
      { ...r, finishedAt: null },
      { ...r, rule: null },
      { ...r, agent: null },
      { ...r, agent: null, rule: null },
      { ...r, state: "queued", attempts: 1, usage: { output: 3 } },
      { ...r, state: "queued", finishedAt: null },
      { ...r, state: "nothing" },
    ]
    rows.forEach((x, i) => db.set("run", i + 1, { ...x, id: i + 1 }))
  })
  const state = snapshot(s, now())
  assert.equal(state.totals.doneToday, 4)
  assert.equal(state.totals.done, 6)
  assert.equal(state.totals.retrying, 1)
  assert.equal(state.lines[0].totals.doneToday, 2)
  assert.equal(state.agents[0].totals.doneToday, 2)
  assert.deepEqual(state.totals.usage, { input: 7, output: 3, cost: 0.5 })
  assert.equal(state.spending.today.tokens, 10)
  assert.equal(state.spending.today.missingTokens, 4)
})
test("pagination keeps old active work visible without breaking the cursor", (t) => {
  const { db, s, emit, work, result, now } = fixture()
  t.after(() => db.close())
  emit("held", "held")
  const held = work()
  for (let i = 0; i < 63; i++) {
    emit("batch" + i, "new")
    result(work())
  }
  const state = snapshot(s, now())
  assert.equal(state.runs.length, 61)
  assert.equal(state.runs.at(-1).id, held.run)
  assert.equal(state.nextBefore, 5)
  assert.deepEqual(
    page(s, state.nextBefore, "notes").runs.map((r) => r.id),
    [4, 3, 2],
  )
})
test("offline work stays held until the worker returns, then its alert closes", (t) => {
  const { db, s, emit, work, step, tx } = fixture()
  t.after(() => db.close())
  emit("x")
  const j = work()
  step(600000)
  assert.equal(db.inState("card", "open").length, 1)
  assert.equal(db.get("run", j.run).state, "claimed")
  tx(() => s.work("worker", "renew", [j.run], 0))
  assert.equal(db.inState("card", "open").length, 0)
  assert.equal(db.get("run", j.run).state, "claimed")
})
test("owner may interrupt retry delay and the third failure warning closes when cancelled", (t) => {
  const { db, s, tx, emit, work, result } = fixture()
  t.after(() => db.close())
  emit("a")
  for (let i = 0; i < 3; i++) {
    if (i) tx(() => s.control("notes", "run", { subject: "ticket" }, "owner"))
    const receipt = result(work(), { outcome: "failed", error: "再次失败", ask })
    assert.equal(receipt.rejected.length, 1)
    assert.equal(work(), null)
  }
  assert.equal(db.inState("card", "open").length, 1)
  tx(() => s.cancel(1))
  assert.equal(db.inState("card", "open").length, 0)
  assert.throws(() => tx(() => s.cancel(1)))
  assert.ok(explain(db, 1).timeline.some((x) => x.text.includes("结束：已停止")))
})
test("quiet notices stay on the dashboard while questions still reach the channel", (t) => {
  const cfg = spec()
  cfg.rules[0].tell = "never"
  const { db, emit, work, result, tx, s, set } = fixture(cfg)
  t.after(() => db.close())
  emit("a")
  result(work(), { notice: [{ title: "内部", text: "留档" }], ask })
  assert.equal(db.inState("card", "open").length, 2)
  assert.equal(tx(() => s.nextCard("web")).card.kind, "ask")
  assert.equal(tx(() => s.nextCard("web")).card, null)
  cfg.rules = []
  set(cfg)
  assert.equal(tx(() => s.answer(1, { choice: 0 }, "owner")).changed, true)
  assert.equal(work(), null)
})
test("bounded delivery attempts, refreshed notice and latest channel state", (t) => {
  const { db, s, tx, step, now } = fixture()
  t.after(() => db.close())
  const next = () => tx(() => s.nextCard("web")).card
  const tell = (text: string) => tx(() => s.tell("source", "inbox", { key: "weekly", text }))
  const { card } = tell("old")
  for (let i = 0; i < 9; i++) {
    assert.equal(next().id, card)
    step(60000)
  }
  assert.equal(next(), null)
  assert.equal(snapshot(s, now()).channels[0].lastFailure?.givenUp, true)
  assert.equal(tell("new").duplicate, false)
  const c = next()
  assert.equal(c.text, "new")
  assert.ok(c.closedAt)
  tx(() => s.delivery("web", c.id, "delivered", { version: c.version }))
  assert.equal(snapshot(s, now()).channels[0].lastFailure, undefined)
})
test("protocol rejects invalid dates, lone surrogates, oversized fields and malformed actions", () => {
  assert.throws(() => eventInput({ type: "data", id: "\uD800" }))
  eventInput({ type: "data", id: "🌠".repeat(200) })
  for (const fields of [
    { summary: "x".repeat(501) },
    { ask: [{ ...ask[0], options: ["only"] }] },
    { ask: Array(6).fill(ask[0]) },
    { notice: [{ title: "no body" }] },
    { later: [{ key: "t", at: "2026-02-30T00:00:00Z", about: "bad" }] },
    { resolve: [{ card: 0, reason: "bad" }] },
  ])
    assert.throws(() => resultInput({ outcome: "done", ...fields }))
})
