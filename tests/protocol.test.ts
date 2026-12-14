import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { once } from "node:events"
import { createHmac } from "node:crypto"
import { httpServer } from "../host/server.ts"
import { fixture, spec } from "./fixture.ts"
import { grant } from "../kernel/credentials.ts"
import { Hub } from "../cli/client.ts"
import { conformance } from "../cli/conformance.ts"
async function setup(t: any) {
  const cfg = spec()
  cfg.sources.inbox.adapter = "github"
  cfg.rules[0].when.types.push("issues.*")
  const f = fixture(cfg)
  const home = mkdtempSync(join(tmpdir(), "cyclepilot-http-"))
  const keys = { owner: "owner-test", source: "source-test", channel: "channel-test", worker: "worker-test" }
  f.tx(() => {
    for (const [role, name] of [
      ["owner", "local"],
      ["source", "inbox"],
      ["channel", "web"],
      ["worker", "worker"],
    ])
      grant(f.db, role, name, (keys as any)[role])
  })
  const server = httpServer(f.s, home, "test")
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const url = "http://127.0.0.1:" + (server.address() as any).port
  f.s.publicUrl = url
  const hub = new Hub({ url, owner: keys.owner, source: { name: "inbox", key: keys.source } })
  t.after(() => {
    server.closeAllConnections()
    server.close()
    f.db.close()
    rmSync(home, { recursive: true, force: true })
  })
  return { ...f, keys, home, hub, url }
}
test("four roles negotiate the complete HTTP contract", async (t) => {
  const { url, keys } = await setup(t)
  await conformance(url, { keys, eventType: "task.new", answerer: "recipient" })
})
test("SSE cursor, cross-role denial, key removal during long poll", async (t) => {
  const { url, keys, hub, s } = await setup(t)
  const ctrl = new AbortController()
  t.after(() => ctrl.abort())
  const seq = s.db.seq()
  const r = await fetch(url + "/v1/stream", {
    headers: { authorization: "Bearer " + keys.owner, "last-event-id": String(seq) },
    signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(7000)]),
  })
  const reader = r.body!.getReader()
  const wait = fetch(url + "/v1/work?claim=x&wait=15", {
    headers: { authorization: "Bearer " + keys.worker },
  })
  const k = await hub.request("/v1/keys", { role: "worker", name: "another" })
  await assert.rejects(hub.request("/v1/state", undefined, k.key), /403/)
  await hub.request("/v1/keys/worker/worker", undefined, keys.owner, "DELETE")
  assert.equal((await wait).status, 401)
  let text = ""
  while (!text.includes("event: fact")) text += new TextDecoder().decode((await reader.read()).value)
  assert.ok(text.includes("id: " + (seq + 1)))
  assert.ok(!text.includes(k.key))
  await reader.cancel()
})
test("signed webhook verifies raw bytes and neutralizes untrusted fields", async (t) => {
  const { home, url, work } = await setup(t)
  writeFileSync(join(home, "secrets.env"), "CYCLEPILOT_SECRET_INBOX=temporary\n")
  const data = JSON.stringify({
    action: "opened",
    repository: { full_name: "team/app" },
    issue: { number: 1, title: "report", body: "text", html_url: "https://example.com/1" },
    agent: "b",
    cwd: "/wrong",
  })
  const send = (secret: string) =>
    fetch(url + "/v1/in/inbox", {
      method: "POST",
      body: data,
      headers: {
        "x-github-event": "issues",
        "x-github-delivery": "test",
        "x-hub-signature-256": "sha256=" + createHmac("sha256", secret).update(data).digest("hex"),
      },
    })
  assert.equal((await send("wrong")).status, 403)
  assert.equal((await send("temporary")).status, 200)
  const j = work()
  assert.equal(j.agent.id, "a")
  assert.equal(j.rule.cwd, "~/notes")
  assert.equal(j.context.events[0].type, "issues.opened")
})
test("public card page escapes text, rejects tampering and accepts one answer", async (t) => {
  const { hub, keys, work, url } = await setup(t)
  await hub.call("emit", { id: "one", type: "task.new" })
  const j = work()
  await hub.request(
    "/v1/runs/" + j.run + "/result",
    { outcome: "done", ask: [{ title: "<script>bad</script>", text: "Continue?", options: ["ok", "no"] }] },
    j.token,
  )
  const { card } = await hub.request("/v1/cards/next", undefined, keys.channel)
  assert.ok(card.link.startsWith(url))
  assert.equal((await fetch(card.link + "x")).status, 403)
  const page = await (await fetch(card.link)).text()
  assert.ok(!page.includes("<script>"))
  assert.match(page, /&lt;script&gt;/)
  const answer = (choice: string) =>
    fetch(card.link, { method: "POST", body: new URLSearchParams({ choice }) })
  assert.equal((await answer("1")).status, 200)
  await answer("0")
  assert.equal(work().context.answers[0].chosen, "no")
})
test("oversized requests and untrusted event fields fail closed", async (t) => {
  const { hub, url, keys } = await setup(t)
  await assert.rejects(hub.call("emit", { id: "a", type: "task.new", cwd: "x" }), /400/)
  const res = await fetch(url + "/v1/events", {
    method: "POST",
    headers: { authorization: "Bearer " + keys.source },
    body: "x".repeat(1048577),
  })
  assert.equal(res.status, 413)
})
