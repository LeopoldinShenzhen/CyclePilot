import test from "node:test"
import assert from "node:assert/strict"
import { fixture, spec } from "./fixture.ts"
import { nextCron, lastCron } from "../kernel/cron.ts"
import { outcome, snapshot } from "../kernel/query.ts"
import { parseRules } from "../protocol/rules.ts"
import { eventInput } from "../protocol/validate.ts"
const ask = [{ title: "选择", options: ["蓝", "绿"], key: "q", text: "颜色" }]
test("timezone, DST gap and repeated hour, calendar syntax", () => {
  assert.equal(nextCron("0 9 * * 1-5", "Asia/Shanghai", "2026-03-01T12:00:00Z"), "2026-03-02T01:00:00.000Z")
  assert.equal(nextCron("30 2 * * *", "America/New_York", "2026-03-08T04:30:00Z"), "2026-03-09T06:30:00.000Z")
  assert.equal(nextCron("30 1 * * *", "America/New_York", "2026-11-01T05:31:00Z"), "2026-11-02T06:30:00.000Z")
  assert.equal(lastCron("30 1 * * *", "America/New_York", "2026-11-01T06:31:00Z"), "2026-11-01T05:30:00.000Z")
  assert.throws(() => nextCron("*/0 * * * *", "UTC", "2026-01-01T00:00:00Z"))
})
test("validation blocks event-controlled commands and broken rules", () => {
  for (const prop of ["cwd", "agent", "access", "command", "source", "hops", "skill"])
    assert.throws(() => eventInput({ id: "a", type: "task.new", [prop]: "x" }))
  for (const subject of ["hello world", "bad\ntext", "*", "x".repeat(101)])
    assert.throws(() => eventInput({ id: "b", type: "task.new", subject }))
  const cfg = spec()
  cfg.rules[0].when = { source: "missing", types: ["*"] }
  assert.throws(() => parseRules(JSON.stringify(cfg)))
})
test("concurrency per object, group limit and duplicate claim", (t) => {
  const { db, emit, work, result, s, now } = fixture()
  t.after(() => db.close())
  assert.equal(emit("1").event, emit("1").event)
  emit("2")
  emit("3", "two")
  emit("4", "three")
  const j = work("same")
  assert.deepEqual(work("same"), j)
  assert.equal(j.context.events.length, 2)
  assert.equal(work().run, 2)
  emit("5")
  assert.equal(work(), null)
  const body = { usage: { input: 200, cached: 20, output: 10, cost: 0.1 }, summary: "ok" }
  const ack = result(j, body)
  assert.deepEqual(result(j, body), { ...ack, duplicate: true })
  assert.throws(() => result(j, { summary: "changed" }))
  assert.equal(work().run, 3)
  assert.equal(snapshot(s, now()).spending.today.tokens, 210)
  assert.equal(outcome(s, 1, "inbox").runs[0].state, "done")
  assert.throws(() => outcome(s, 1, "elsewhere"))
})
test("failure merges queued work, backoff, session resume and fallback", (t) => {
  const { db, emit, work, step, result } = fixture()
  t.after(() => db.close())
  emit("1")
  const j = work()
  emit("2")
  result(j, { outcome: "failed", error: "retry", session: "old" })
  assert.equal(work(), null)
  step(299999)
  assert.equal(work(), null)
  step(1)
  const j2 = work()
  assert.equal(j2.context.events.length, 2)
  assert.equal(j2.session, "old")
  result(j2, { outcome: "failed", limitedUntil: "2026-03-01T01:00:00Z" })
  const j3 = work()
  assert.equal(j3.agent.id, "b")
  assert.equal(j3.session, null)
  result(j3)
  step(3600000)
  emit("3")
  assert.equal(work().agent.id, "a")
})
test("a scheduled reminder and an approval resume their originating conversation", (t) => {
  const { db, emit, work, result, s, tx, step } = fixture()
  t.after(() => db.close())
  emit("1")
  const j = work()
  result(j, {
    ask,
    session: "one",
    later: [{ key: "recheck", at: "2026-03-01T00:01:00Z", about: "再看一次" }],
  })
  const c = tx(() => s.nextCard("web")).card
  tx(() => s.delivery("web", c.id, "delivered", { version: 1, ref: "m" }))
  assert.throws(() => tx(() => s.delivery("web", c.id, "answer", { choice: 0, by: "other", ref: "m" })))
  tx(() => s.delivery("web", c.id, "answer", { choice: 1, by: "recipient", ref: "m" }))
  assert.equal(tx(() => s.answer(c.id, { choice: 0 }, "owner")).changed, false)
  const j2 = work()
  assert.equal(j2.session, "one")
  assert.equal(j2.context.answers[0].chosen, "绿")
  assert.equal(j2.context.waiting.length, 1)
  result(j2)
  step(61000)
  const j3 = work()
  assert.equal(j3.context.timers[0].key, "recheck")
  assert.equal(j3.session, "one")
  result(j3, {
    later: [
      { key: "x", at: "2026-03-01T00:02:00Z", about: "复核" },
      { key: "x", cancel: true },
    ],
  })
  assert.equal(db.all("timer").length, 0)
})
test("a transaction with a malformed receipt leaves no partial data", (t) => {
  const { db, emit, work, result, tx, s } = fixture()
  t.after(() => db.close())
  emit("1")
  const j = work()
  const seq = db.seq()
  assert.throws(() => result(j, { ask, events: [{ id: "bad", type: "task.new", agent: "x" }] }))
  assert.throws(() =>
    tx(() => {
      s.card({ title: "temporary" })
      throw Error("rollback")
    }),
  )
  assert.equal(db.seq(), seq)
  assert.equal(db.all("card").length, 0)
  const out = result(j, { events: [{ id: "bad", type: "other" }], resolve: [{ card: 42, reason: "test" }] })
  assert.equal(out.rejected.length, 2)
})
test("event chain stops after eight generations even across approvals", (t) => {
  const { db, emit, work, result, s, tx } = fixture()
  t.after(() => db.close())
  emit("seed")
  for (let i = 0; i < 9; i++) {
    const j = work()
    assert.ok(j)
    result(j, { ask })
    const c = db.inState("card", "open")[0]
    tx(() => s.answer(c.id, { choice: 0 }, "owner"))
    result(work(), { events: [{ id: String(i), type: "task.child", subject: "ticket" }] })
  }
  assert.equal(work(), null)
  assert.equal(db.all("event").filter((e) => !e.input.trigger).length, 10)
  assert.equal(db.all("event").filter((e) => e.input.trigger === "answer").length, 9)
  assert.equal(db.inState("card", "open")[0].key, "hops")
})
test("cron catches up once and does not enqueue missed ticks during pause", (t) => {
  const cfg = spec()
  cfg.rules[0].when = { cron: "*/10 * * * *" }
  const { db, s, tx, step, work, result } = fixture(cfg)
  t.after(() => db.close())
  step(3600000)
  const j = work()
  assert.equal(j.context.events.length, 1)
  result(j)
  tx(() => s.control("notes", "pause", { until: "2026-03-01T02:01:00Z" }, "owner"))
  step(3600000)
  assert.equal(work(), null)
  step(61000)
  assert.equal(work(), null)
  step(600000)
  assert.ok(work())
})
test("active jobs retain configuration and acknowledge cancellation", (t) => {
  const cfg = spec()
  const { db, s, tx, emit, work, result, set } = fixture(cfg)
  t.after(() => db.close())
  emit("a")
  const first = work("claim")
  cfg.rules[0].prompt = "Updated"
  set(cfg)
  assert.deepEqual(work("claim"), first)
  tx(() => s.cancel(first.run))
  assert.deepEqual(tx(() => s.work("worker", "h", [1], 0)).cancel, [1])
  result(first, { outcome: "failed", error: "stopped" })
  assert.equal(db.get("run", 1).state, "cancelled")
  emit("b")
  assert.equal(work().rule.prompt, "Updated")
})
test("an offline worker holds its job, a missing job releases its lane and accepts a late receipt", (t) => {
  const { db, emit, work, step, result } = fixture()
  t.after(() => db.close())
  emit("a")
  const j = work()
  step(301000)
  assert.equal(db.get("run", 1).state, "claimed")
  assert.equal(work(), null)
  assert.equal(db.get("run", 1).state, "unknown")
  emit("b")
  const newer = work()
  assert.equal(newer.run, 2)
  result(j)
  assert.equal(db.get("run", 1).state, "done")
  assert.equal(db.get("run", 2).state, "claimed")
})
test("log rebuilding restores identical projection after intervening changes", (t) => {
  const { db, work, result, emit, now, s } = fixture()
  t.after(() => db.close())
  emit("x")
  result(work(), { ask })
  const before = snapshot(s, now())
  db.db.exec("DELETE FROM view_rows")
  db.rebuild()
  assert.deepEqual(snapshot(s, now()), before)
})
