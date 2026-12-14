import { Scheduler } from "../kernel/scheduler.ts"
import { Ledger } from "../kernel/store.ts"
import { parseRules } from "../protocol/rules.ts"
export function spec() {
  return {
    timezone: "Asia/Shanghai",
    sources: { inbox: { name: "入口" } },
    agents: { a: { worker: "worker", use: "demo", fallback: "b" }, b: { worker: "worker", use: "demo" } },
    channels: { web: { name: "Web", links: true, answerers: ["recipient"] } },
    rules: [
      {
        name: "notes",
        when: { source: "inbox", types: ["task.*"] },
        to: "a",
        parallel: 2,
        emits: { source: "inbox", types: ["task.*"] },
        cwd: "~/notes",
        prompt: "Review",
      },
    ],
  } as any
}
export function fixture(config = spec(), file = ":memory:") {
  const db = new Ledger(file),
    s = new Scheduler(db, Buffer.alloc(32, 1))
  let at = "2026-03-01T00:00:00.000Z"
  const set = (cfg: any) => s.configure(parseRules(JSON.stringify(cfg)), at)
  set(config)
  const tx = (fn: () => any) => s.change("test", {}, fn, at)
  let claim = 0
  return {
    db,
    s,
    set,
    tx,
    now: () => at,
    step: (ms: number) => {
      at = new Date(Date.parse(at) + ms).toISOString()
      s.tick(at)
    },
    emit: (id: string, subject = "ticket") => tx(() => s.receive("inbox", { id, type: "task.new", subject })),
    work: (id?: string) => tx(() => s.work("worker", id ?? "c" + ++claim, [], 1)).job,
    result: (j: any, body: any = {}) =>
      tx(() => s.submit(j.run, j.token, "result", { outcome: "done", ...body })),
  }
}
