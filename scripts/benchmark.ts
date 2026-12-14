import { fixture } from "../tests/fixture.ts"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mkdtempSync, rmSync } from "node:fs"
const root = mkdtempSync(join(tmpdir(), "cyclepilot-perf-"))
const start = performance.now()
const { emit, work, result, db } = fixture(undefined, join(root, "cyclepilot.db"))
const ready = performance.now()
const samples: number[] = []
try {
  for (let i = 0; i < 300; i++) {
    emit(String(i))
    const t = performance.now()
    const job = work()
    samples.push(performance.now() - t)
    result(job, { summary: "ok" })
  }
  const end = performance.now()
  samples.sort((a, b) => a - b)
  db.rebuild()
  console.log(
    JSON.stringify({
      platform: process.platform,
      node: process.version,
      rounds: samples.length,
      initMs: +(ready - start).toFixed(2),
      roundsPerSecond: Math.round((samples.length * 1000) / (end - ready)),
      claimP99Ms: +samples[Math.floor(samples.length * 0.99)].toFixed(3),
      rebuildMs: +(performance.now() - end).toFixed(2),
    }),
  )
} finally {
  db.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
}
