import { fork } from "node:child_process"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import assert from "node:assert/strict"
import { Ledger } from "../kernel/store.ts"
if (process.argv[2] === "writer") {
  const db = new Ledger(process.argv[3])
  const write = () => db.transaction(new Date().toISOString(), "append", {}, () => db.next("ack"))
  const n = write()
  process.send!(n, undefined, undefined, () => {
    for (;;) write()
  })
} else {
  const dir = mkdtempSync(join(tmpdir(), "cyclepilot-crash-")),
    path = join(dir, "cyclepilot.db")
  const rounds = Number(process.argv[2] ?? 10)
  let ack = 0
  try {
    for (let i = 0; i < rounds; i++) {
      const child = fork(import.meta.filename, ["writer", path], {
        silent: true,
        execArgv: ["--disable-warning=ExperimentalWarning"],
      })
      const exit = once(child, "exit")
      try {
        const [reported] = await once(child, "message", { signal: AbortSignal.timeout(12000) })
        assert.ok(reported > ack)
        ack = reported
      } finally {
        child.kill("SIGKILL")
        await exit
      }
      const db = new Ledger(path)
      try {
        assert.ok(db.get("counter", "ack") >= ack)
        const n = db.seq()
        db.rebuild()
        assert.equal(db.get("counter", "ack"), n)
      } finally {
        db.close()
      }
    }
    console.log(JSON.stringify({ forcedExits: rounds, lastAcknowledged: ack, lost: 0 }))
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 6 })
  }
}
