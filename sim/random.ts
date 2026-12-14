import { fixture } from "../tests/fixture.ts"
import assert from "node:assert/strict"
import { snapshot } from "../kernel/query.ts"
const seed = Number(process.argv[2] ?? 24301),
  steps = Number(process.argv[3] ?? 20000)
assert.ok(Number.isSafeInteger(steps) && steps > 0)
let state = seed
const pick = (n: number) => {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0
  return Math.floor((n * state) / 4294967296)
}
let retries = 0,
  restores = 0,
  claims = 0,
  drops = 0,
  events = 0
for (let offset = 0; offset < steps; offset += 200) {
  const { s, db, work, emit, result, tx, step, now } = fixture()
  const jobs = new Map<number, any>()
  let serial = 0
  try {
    for (let n = 0; n < Math.min(200, steps - offset); n++) {
      const op = pick(12)
      if (op <= 3) {
        const id = String(++serial),
          subject = "ref" + pick(6)
        const e = emit(id, subject)
        events++
        if (pick(3) === 0) {
          assert.equal(emit(id, subject).event, e.event)
          drops++
        }
      } else if (op <= 5) {
        const claim = "claim-" + n,
          j = work(claim)
        if (j) {
          assert.deepEqual(work(claim), j)
          jobs.set(j.run, j)
          claims++
        }
      } else if (op <= 8 && jobs.size) {
        const job = [...jobs.values()][pick(jobs.size)]
        const fail = op === 6
        const b = fail
          ? { outcome: "failed", error: "transient" }
          : { summary: "ok", usage: { input: 3, output: 2 } }
        if (fail) retries++
        const receipt = result(job, b)
        assert.deepEqual({ ...receipt, duplicate: true }, result(job, b))
        jobs.delete(job.run)
      } else if (op === 9) {
        const before = db.seq()
        assert.throws(() =>
          tx(() => {
            s.receive("inbox", { type: "task.new", id: "rolled-back" })
            throw Error("interrupt")
          }),
        )
        assert.equal(db.seq(), before)
      } else if (op === 10 && pick(8) === 0) {
        const previous = snapshot(s, now())
        db.rebuild()
        assert.deepEqual(snapshot(s, now()), previous)
        restores++
      } else step(pick(90000))
      const live = db.inState("run", "claimed")
      for (const r of db.inState("run", "unknown")) {
        assert.ok(!r.finishedAt && jobs.has(r.id))
      }
      assert.ok(live.length <= 2)
      assert.equal(live.length, new Set(live.map((x) => x.lane)).size)
      const waiting = db.inState("run", "queued")
      assert.equal(waiting.length, new Set(waiting.map((x) => x.lane)).size)
    }
    for (const e of db.all("event")) {
      assert.equal(e.runs.length, 1)
      assert.ok(db.get("run", e.runs[0]).eventIds.includes(e.id))
    }
  } catch (e) {
    console.error({ seed, offset, state })
    throw e
  } finally {
    db.close()
  }
}
console.log(JSON.stringify({ seed, steps, events, claims, retries, restores, drops }))
