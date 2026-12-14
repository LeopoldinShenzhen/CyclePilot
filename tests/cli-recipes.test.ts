import assert from "node:assert/strict"
import test from "node:test"
import { join, isAbsolute } from "node:path"
import { existsSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { once } from "node:events"
import { randomBytes } from "node:crypto"
import { createServer } from "node:http"
import { prepare, names } from "../examples/recipes/prepare.ts"
import { probe, transition } from "../examples/recipes/website-watch/check.ts"
import { approved } from "../examples/recipes/ops-alerts/restart.ts"
import { handoff } from "../examples/recipes/browser-handoff/handoff.ts"
import { ROOT, secret } from "../cli/local.ts"
import { receipt } from "../worker/contract.ts"
import { conformance } from "../cli/conformance.ts"
import { Scheduler } from "../kernel/scheduler.ts"
import { Ledger } from "../kernel/store.ts"
import { grant } from "../kernel/credentials.ts"
import { httpServer } from "../host/server.ts"
import { parseRules } from "../protocol/rules.ts"

test("eight rule templates resolve all local skill and command paths", () => {
  assert.equal(names.length, 8)
  for (const name of names) {
    const config = prepare(name, ROOT)
    for (const rule of config.rules) {
      assert.equal(rule.cwd, ROOT)
      if (rule.skill) assert.ok(isAbsolute(rule.skill) && existsSync(rule.skill))
      const a = config.agents[rule.to]
      if (a.use === "command") assert.ok(existsSync(a.command[1]))
    }
  }
})
test("recipe scripts run without external data or side effects", () => {
  const env = { ...process.env }
  for (const key of [
    "CYCLEPILOT_INBOX_SOURCES",
    "CYCLEPILOT_BRIEF_SOURCES",
    "CYCLEPILOT_SITE",
    "CYCLEPILOT_BROWSER",
  ])
    delete env[key]
  const script = (file: string, ...args: string[]) =>
    execFileSync(
      process.execPath,
      [
        join(
          ROOT,
          "examples",
          "recipes",
          import.meta.filename.endsWith(".js") ? file.replace(/\.ts$/, ".js") : file,
        ),
        ...args,
      ],
      {
        encoding: "utf8",
        env,
        windowsHide: true,
      },
    )
  assert.equal(receipt(script("website-watch/check.ts", "--sample")).events[0].type, "site.down")
  assert.equal(receipt(script("github-issues/watch.ts", "--sample")).events[0].subject, "#17")
  assert.equal(receipt(script("browser-handoff/handoff.ts")).events[0].type, "browser.request")
  assert.equal(JSON.parse(script("feishu-brief/collect.ts")).sources.length, 2)
  assert.equal(JSON.parse(script("inbox-triage/collect.ts")).messages.length, 1)
  assert.match(script("ops-alerts/restart.ts", "--sample"), /模拟/)
  assert.equal(approved({ answers: [] }), false)
  assert.throws(() => handoff({ url: "https://example.org", allowedHosts: [] }, "test"))
})
test("site probes report transitions and suppress steady-state noise", async (t) => {
  const local = createServer((_req, res) => res.end("Ready"))
  local.listen(0, "127.0.0.1")
  await once(local, "listening")
  t.after(() => {
    local.close()
    local.closeAllConnections()
  })
  const addr = local.address()
  assert.ok(addr && typeof addr === "object")
  const site = { url: "http://127.0.0.1:" + addr.port, contains: "Ready" }
  const good = await probe(site)
  const bad = await probe({ ...site, contains: "Missing" })
  assert.equal(transition(site, undefined, good).length, 0)
  assert.equal(transition(site, true, bad)[0].type, "site.down")
  assert.equal(transition(site, false, bad).length, 0)
  assert.equal(transition(site, false, good)[0].type, "site.recovered")
})
test("conformance runs twice against the same dedicated SQLite hub", async (t) => {
  const db = new Ledger(":memory:")
  const scheduler = new Scheduler(db, randomBytes(32))
  const now = new Date().toISOString()
  const keys = { source: secret(), owner: secret(), worker: secret(), channel: secret() }
  db.transaction(now, "bootstrap", {}, () => {
    for (const [role, key] of Object.entries(keys)) grant(db, role, "local", key)
  })
  const sample = prepare("morning-brief", ROOT)
  sample.rules[0].when = { source: "local", types: ["check.test"] }
  sample.rules[0].parallel = 2
  sample.channels = { local: { answerers: ["tester"] } }
  scheduler.configure(parseRules(JSON.stringify(sample)), now)
  const server = httpServer(scheduler, ROOT, "test")
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    server.close()
    server.closeAllConnections()
    db.close()
  })
  const addr = server.address()
  assert.ok(addr && typeof addr === "object")
  const url = "http://127.0.0.1:" + addr.port
  const fixture = { keys, eventType: "check.test", answerer: "tester" }
  await conformance(url, fixture)
  await conformance(url, fixture)
})
