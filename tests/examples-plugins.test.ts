import { test } from "node:test"
import assert from "node:assert/strict"
import { createHmac, randomBytes } from "node:crypto"
import { spawnSync } from "node:child_process"
import {
  mkdtempSync,
  copyFileSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  readFileSync,
  readdirSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { loadAgent, suffix } from "../worker/agents.ts"
import { receipt } from "../worker/contract.ts"
import { translate } from "../host/plugins.ts"
import { eventInput } from "../protocol/validate.ts"

test("External modules verify an order, run an isolated command and publish an idempotent card", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "cyclepilot-examples-"))
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 4 }))
  const moduleFile = (name: string) => join(home, "plugins", "hello-" + name, name + ".ts")
  for (const name of ["source", "channel", "agent"]) {
    mkdirSync(join(home, "plugins", "hello-" + name), { recursive: true })
    copyFileSync(
      join(import.meta.dirname, "..", "examples", "plugins", "hello-" + name, name + suffix),
      moduleFile(name),
    )
  }
  const secret = randomBytes(24).toString("hex")
  writeFileSync(join(home, "secrets.env"), "CYCLEPILOT_SECRET_SAMPLE_SHOP=" + secret)
  const body = Buffer.from(JSON.stringify({ id: "100", note: "客户留言", agent: "other", cwd: "other" }))
  const headers = { "x-order-signature": createHmac("sha256", secret).update(body).digest("hex") }
  const send = (b: Buffer) => translate(home, "hello-source", "sample-shop", headers, b)
  await assert.rejects(send(Buffer.concat([body, Buffer.from(" ")])))
  const [event] = await send(body)
  assert.equal(eventInput(event).type, "order.created")
  assert.equal(event.agent, undefined)
  assert.equal(event.cwd, undefined)
  const plugin = await loadAgent("hello-agent", home)
  const contextFile = join(home, "context.json")
  writeFileSync(contextFile, JSON.stringify({ events: [event] }))
  const [program, ...args] = plugin.command({
    session: "sample",
    resume: null,
    contextFile,
    folder: home,
    cwd: home,
    access: "read",
    prompt: "核对订单",
  })
  const child = spawnSync(program, args, { windowsHide: true, encoding: "utf8", timeout: 8000 })
  const parsed = plugin.read(child.stdout, child.status, child.stderr)
  assert.equal(parsed.session, "sample")
  const [notice] = receipt(parsed.text!).notice
  assert.equal(notice.fyi, true)
  const controller = new AbortController()
  const directory = join(home, "inbox")
  let version = 0
  const channel = (await import(pathToFileURL(moduleFile("channel")).href)).default
  await channel({
    signal: controller.signal,
    options: { directory },
    log: () => {},
    hub: {
      nextCard: async () => ({
        card: { id: 7, version: ++version, ...notice, state: "closed", link: "private" },
      }),
      failed: async () => assert.fail("delivery failed"),
      delivered: async (id: number, v: number, ref: string) => {
        assert.equal(id, 7)
        assert.equal(ref, "card-7.json")
        if (v === 2) controller.abort()
      },
    },
  })
  assert.deepEqual(readdirSync(directory), ["card-7.json"])
  const saved = JSON.parse(readFileSync(join(directory, "card-7.json"), "utf8"))
  assert.equal(saved.version, 2)
  assert.equal(saved.link, undefined)
})
