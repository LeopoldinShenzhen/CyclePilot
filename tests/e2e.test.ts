import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { once } from "node:events"
import { setTimeout as delay } from "node:timers/promises"
import { createServer } from "node:net"
import { spawn, execFile } from "node:child_process"
import { promisify } from "node:util"
import { Hub } from "../cli/client.ts"
import { PROGRAM } from "../cli/local.ts"
import { Ledger } from "../kernel/store.ts"
async function wait<T>(poll: () => Promise<T>, ms = 18000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const result = await poll()
    if (result) return result
    await delay(120)
  }
  throw Error("等待超时")
}
test(
  "real CLI · ask, restart, answer, hot reload, pause, replay and rebuild",
  { timeout: 70000 },
  async (t) => {
    const portCheck = createServer()
    portCheck.listen(0, "127.0.0.1")
    await once(portCheck, "listening")
    const port = (portCheck.address() as any).port
    portCheck.close()
    await once(portCheck, "close")
    const home = mkdtempSync(join(tmpdir(), "cyclepilot-e2e-"))
    const rules = join(home, "rules.json")
    const env = { ...process.env, CYCLEPILOT_HOME: home, CYCLEPILOT_RULES: rules }
    const cli = async (...args: string[]) =>
      (
        await promisify(execFile)(process.execPath, [PROGRAM, ...args], {
          env,
          windowsHide: true,
          timeout: 12000,
        })
      ).stdout
    await cli("init", "--no-service", "--port", String(port), "--agent", "demo")
    const config = JSON.parse(readFileSync(join(home, "config.json"), "utf8"))
    const hub = new Hub(config)
    const status = () => hub.call("status", {})
    let child: ReturnType<typeof spawn> | undefined,
      stderr = ""
    async function boot() {
      child = spawn(process.execPath, [PROGRAM, "up"], {
        env,
        windowsHide: true,
        stdio: ["ignore", "ignore", "pipe"],
      })
      child.stderr?.on("data", (x) => (stderr += x))
      await wait(async () => {
        if (child?.exitCode != null) throw Error(stderr)
        return status().catch(() => false)
      })
    }
    async function stop() {
      if (child && child.exitCode == null && child.signalCode == null) {
        const stopped = once(child, "exit")
        child.kill()
        await stopped
      }
      child = undefined
    }
    t.after(async () => {
      await stop()
      rmSync(home, { force: true, recursive: true, maxRetries: 6, retryDelay: 150 })
    })
    await boot()
    const preview = JSON.parse(await cli("emit", "demo.start", "--dry-run"))
    assert.equal(preview.routed[0].rule ?? preview.routed[0].name, "demo")
    assert.match(await cli("try"), /绿色/)
    const c = (await status()).cards[0]
    assert.equal(c.options[1], "绿色")
    await stop()
    const db = new Ledger(join(home, "cyclepilot.db"))
    try {
      db.rebuild()
      assert.equal(db.get("card", c.id).state, "open")
    } finally {
      db.close()
    }
    await boot()
    await cli("answer", String(c.id), "2")
    const done: any = await wait(async () =>
      (await status()).runs.find((x: any) => x.id === 2 && x.finishedAt),
    )
    assert.match(done.summary, /绿色/)
    assert.equal((await status()).cards.length, 0)
    assert.ok((await hub.call("why", { run: 2 })).facts.some((x: any) => x.kind === "answer"))
    assert.match(await cli("why", "2"), /绿色/)
    const saved = readFileSync(rules, "utf8")
    writeFileSync(rules, "{")
    await wait(async () => (await status()).cards.some((x: any) => x.key === "config-error"))
    assert.equal((await status()).lines.length, 1)
    writeFileSync(rules, saved)
    await wait(async () => (await status()).cards.length === 0)
    const pause = await hub.call("pause", { rule: "demo" })
    assert.ok(pause.changed)
    const e = { id: "example", type: "demo.start" }
    assert.deepEqual((await hub.call("emit", e)).paused, ["demo"])
    assert.equal((await hub.call("emit", e)).duplicate, true)
    await hub.call("resume", { rule: "demo" })
    const replay = { rule: "demo", since: pause.paused.since }
    assert.equal((await hub.call("replay", replay)).events.length, 1)
    assert.equal((await hub.call("replay", replay)).events.length, 0)
    await wait(async () => (await status()).cards.length === 1)
    assert.doesNotMatch(stderr, /未能提交|错误|异常/)
  },
)
