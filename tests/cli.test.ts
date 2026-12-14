import assert from "node:assert/strict"
import test from "node:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { spawnSync } from "node:child_process"
import { parse } from "../cli/main.ts"
import { splitCommand, PROGRAM, ROOT, secret } from "../cli/local.ts"
import { Ledger } from "../kernel/store.ts"
import { Hub } from "../cli/client.ts"
import { wakeups } from "../cli/views.ts"
import { createServer } from "node:http"
import { once } from "node:events"

test("command grammar rejects conflicting, unknown and empty options", () => {
  assert.deepEqual(parse(["emit", "--summary=hello world", "issue.opened"]).args, ["issue.opened"])
  assert.throws(() => parse(["emit", "--id", "--dry-run", "issue.opened"]))
  assert.throws(() => parse(["stop", "1", "--yes"]))
  assert.throws(() => parse(["status", "--json", "--json"]))
  assert.deepEqual(splitCommand('"C:\\Apps\\Local Tool.exe" run {prompt}'), [
    "C:\\Apps\\Local Tool.exe",
    "run",
    "{prompt}",
  ])
  assert.throws(() => splitCommand('run "hello {prompt}"'))
})

test("CLI offline setup, dry run, MCP negotiation and backup recovery", (t) => {
  const home = mkdtempSync(join(tmpdir(), "cyclepilot-test-"))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const env = { ...process.env, CYCLEPILOT_HOME: home, CYCLEPILOT_RULES: join(home, "rules.json") }
  const cli = (args: string[], input = "") => {
    const r = spawnSync(process.execPath, [PROGRAM, ...args], {
      env,
      windowsHide: true,
      encoding: "utf8",
      input,
    })
    assert.equal(r.status, 0, r.stderr + " " + r.stdout)
    return r.stdout
  }
  cli(["init", "--no-service", "--agent", "demo"])
  assert.match(cli(["check"]), /1 条/)
  assert.match(cli(["rules", "explain"]), /demo.start/)
  assert.equal(JSON.parse(cli(["emit", "demo.start", "--dry-run"])).routed[0].agent, "demo")
  const rpc = ["initialize", "ping", "tools/list"]
    .map((method, id) => JSON.stringify({ jsonrpc: "2.0", id, method }))
    .join("\n")
  const responses = cli(["mcp"], rpc)
    .trim()
    .split(/\r?\n/)
    .map((row) => JSON.parse(row).result)
  assert.equal(responses[0].serverInfo.name, "cyclepilot")
  assert.equal(responses[2].tools.length, 12)
  const ledger = new Ledger(join(home, "cyclepilot.db"))
  const stamp = new Date().toISOString()
  ledger.transaction(stamp, "test", {}, () => ledger.set("test", "k", "ok"))
  const master = join(home, "master.key")
  const initial = secret()
  writeFileSync(master, initial)
  const backup = join(home, "backup-test")
  try {
    cli(["backup", backup])
  } finally {
    ledger.close()
  }
  writeFileSync(master, secret())
  cli(["restore", backup, "--yes"])
  assert.equal(readFileSync(master, "utf8"), initial)
  const restored = new Ledger(join(home, "cyclepilot.db"))
  try {
    assert.equal(restored.get("test", "k"), "ok")
  } finally {
    restored.close()
  }
})

test("HTTP client isolates owner and source, reports real wakeup reasons", async (t) => {
  const server = createServer((req, res) => {
    const path = req.url ?? ""
    const identity = req.headers.authorization
    const emit = path === "/v1/events"
    if (identity !== "Bearer " + (emit ? "source-key" : "owner-key")) {
      res.writeHead(403).end()
      return
    }
    const runs = [
      { id: 3, rule: "r", events: [{ type: "card.answer", source: "external" }] },
      { id: 2, rule: "r", events: [{ type: "card.answer", card: 3 }], answers: [{}] },
      { id: 1, rule: "r", events: [{ type: "timer.later", key: "foo" }], timers: [{}] },
    ]
    res.setHeader("Content-Type", "application/json")
    res.end(JSON.stringify(emit ? { event: 11 } : path === "/v1/runs?limit=20" ? { runs } : { facts: [] }))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const address = server.address()
  assert.ok(address && typeof address === "object")
  const hub = new Hub({
    url: "http://127.0.0.1:" + address.port,
    owner: "owner-key",
    source: { name: "local", key: "source-key" },
  })
  assert.equal((await hub.call("emit", { id: "1", type: "x" })).event, 11)
  const result = await wakeups(hub, undefined, 20)
  assert.deepEqual(
    result.groups.map((x) => x.reason),
    ["event", "answer", "timer"],
  )
  const limited = new Hub({ url: hub.options.url, owner: "owner-key" })
  await assert.rejects(limited.call("emit", { id: "2", type: "x" }), /授权/)
})

test("local installation and update keep private files after uninstall", (t) => {
  const home = mkdtempSync(join(tmpdir(), "cyclepilot-install-"))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const env = {
    ...process.env,
    CYCLEPILOT_HOME: home,
    CYCLEPILOT_RULES: join(home, "rules.json"),
    CYCLEPILOT_REPO: ROOT,
  }
  const run = (script: string, ...args: string[]) => {
    const r = spawnSync(process.execPath, [script, ...args], { env, windowsHide: true, encoding: "utf8" })
    assert.equal(r.status, 0, r.stderr + r.stdout)
  }
  const suffix = import.meta.filename.endsWith(".ts") ? ".ts" : ".js"
  const entry = join(home, "app", "bin", "cyclepilot" + suffix)
  run(join(ROOT, "cli", "install" + suffix), "--no-service", "--agent", "demo")
  const initial = readFileSync(join(home, "config.json"), "utf8")
  run(entry, "update")
  run(entry, "check")
  run(entry, "uninstall", "--yes")
  assert(!existsSync(entry))
  assert.equal(readFileSync(join(home, "config.json"), "utf8"), initial)
})
