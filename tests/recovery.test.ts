import assert from "node:assert/strict"
import test from "node:test"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomBytes } from "node:crypto"
import { mkdtempSync, writeFileSync, rmSync } from "node:fs"
import { up } from "../host/runtime.ts"
import { hash } from "../kernel/credentials.ts"
import { fixture, spec } from "./fixture.ts"
import { Ledger } from "../kernel/store.ts"
import { Client } from "../protocol/client.ts"
import { schema } from "../protocol/schema.ts"
import { grant } from "../kernel/credentials.ts"
import { httpServer } from "../host/server.ts"
import { once } from "node:events"

test("startup rejects missing, damaged and mismatched master keys", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "cyclepilot-key-"))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const db = new Ledger(join(dir, "cyclepilot.db"))
  try {
    db.transaction(new Date().toISOString(), "install", {}, () => {
      db.set("settings", "installed", true)
      db.set("settings", "masterDigest", hash(randomBytes(32).toString("base64url")))
    })
  } finally {
    db.close()
  }
  const start = () => up(dir, { hub: { listen: "127.0.0.1:3350" } }, AbortSignal.timeout(2500))
  await assert.rejects(start(), /缺少 master/)
  writeFileSync(join(dir, "master.key"), "")
  await assert.rejects(start(), /损坏/)
  writeFileSync(join(dir, "master.key"), randomBytes(32).toString("base64url"))
  await assert.rejects(start(), /不匹配/)
})
test("queued delivery retries respect versions and a late first delivery", (t) => {
  const { db, s, tx, step } = fixture()
  t.after(() => db.close())
  const next = () => tx(() => s.nextCard("web")).card
  const c = tx(() => s.card({ title: "Check" }))
  assert.throws(() => tx(() => s.delivery("web", c.card, "delivered", {})))
  const first = next()
  tx(() => s.delivery("web", first.id, "failed", { version: 1, error: "network" }))
  assert.equal(next(), null)
  step(59999)
  assert.equal(next(), null)
  step(1)
  assert.equal(next().version, 1)
  tx(() => s.delivery("web", first.id, "delivered", { version: 1, ref: "ref1" }))
  tx(() => s.answer(first.id, { text: "确认" }, "owner"))
  const update = next()
  assert.equal(update.state, "closed")
  assert.equal(update.version, 2)
  assert.equal(update.ref, "ref1")
})
test("an external question only resumes on its configured execution node", (t) => {
  const cfg = spec()
  cfg.elsewhere = [{ name: "weekly", source: "inbox", to: "a", cwd: "~/notes", prompt: "File this report" }]
  const { db, s, tx, work } = fixture(cfg)
  t.after(() => db.close())
  const request = { task: "weekly", ask: { title: "Continue?", text: "Ready", options: ["go", "stop"] } }
  assert.throws(() => tx(() => s.tell("worker", "wrong", request)))
  const c = tx(() => s.tell("worker", "worker", request))
  assert.equal(tx(() => s.tell("worker", "worker", request)).duplicate, true)
  tx(() => s.answer(c.card, { choice: 0 }, "owner"))
  assert.equal(work().context.answers[0].chosen, "go")
})
test("agent maxActive limits independent lanes and activities inside a paused rule stay queued", (t) => {
  const cfg = spec()
  cfg.agents.a.maxActive = 1
  const { db, s, tx, emit, work, result } = fixture(cfg)
  t.after(() => db.close())
  emit("one", "x")
  emit("two", "y")
  const j = work()
  assert.equal(work(), null)
  tx(() => s.control("notes", "pause", {}, "owner"))
  result(j)
  assert.equal(work(), null)
  tx(() => s.control("notes", "resume", {}, "owner"))
  assert.equal(work().context.events[0].subject, "y")
})
test("a new attempt cannot spend or dispatch twice under a retired token", (t) => {
  const { db, emit, work, result, step } = fixture()
  t.after(() => db.close())
  emit("one")
  const first = work()
  const failure = { outcome: "failed", usage: { input: 12, output: 3 } }
  result(first, failure)
  step(300000)
  const second = work()
  assert.notEqual(first.token, second.token)
  result(first, failure)
  assert.throws(() => result(first, { summary: "late" }))
  result(second, { usage: { output: 11 }, notice: [{ title: "once", text: "Done", fyi: true }] })
  assert.deepEqual(db.get("run", 1).usage, { input: 12, output: 14 })
  assert.equal(db.all("card").length, 1)
})
test("public client roundtrip, schema and isolated source lookup", async (t) => {
  const { db, s, tx } = fixture()
  tx(() => {
    grant(db, "source", "inbox", "s")
    grant(db, "source", "unrelated", "s2")
    grant(db, "worker", "worker", "w")
  })
  const server = httpServer(s, ".", "test")
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    server.closeAllConnections()
    server.close()
    db.close()
  })
  const url = "http://127.0.0.1:" + (server.address() as any).port
  const source = new Client(url, "s"),
    worker = new Client(url, "w")
  const e = await source.emit({ type: "task.new", id: "test" })
  const { job } = await worker.claim("one")
  for (const name of schema.$defs.job.required) assert.ok(name in job)
  await new Client(url, job.token).result(job.run, { outcome: "done", summary: "ok" })
  assert.equal((await source.outcome(e.event)).runs[0].summary, "ok")
  await assert.rejects(new Client(url, "s2").outcome(e.event), /未知事件/)
})
