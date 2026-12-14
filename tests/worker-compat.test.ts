import test from "node:test"
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { writeFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync } from "node:fs"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { receipt, failure, instructions } from "../worker/contract.ts"
import { desktopPrograms, executable, type Turn } from "../worker/agents.ts"
import acp from "../plugins/acp/agent.ts"
import claude from "../plugins/claude/agent.ts"
import codex from "../plugins/codex/agent.ts"

const fence = "\x60\x60\x60"
const mark = (payload: any) => fence + "cyclepilot\n" + JSON.stringify(payload) + "\n" + fence
test("Last marked receipt is selected independently of trailing prose or data examples", () => {
  const pick = { later: [{ key: "later", cancel: true }] }
  const msg = [
    "NOTHING: unchanged",
    mark({ notice: [{ title: "old" }] }),
    mark(pick),
    fence + "json\n{}\n" + fence,
    "explanation",
  ].join("\n")
  assert.deepEqual(receipt(msg), { outcome: "nothing", summary: "unchanged", ...pick })
  const text = "literal " + fence + " is part of an answer"
  assert.equal(receipt(mark({ notice: [{ title: "heading", text }] })).notice[0].text, text)
  assert.throws(() => receipt("ok\n" + mark(pick) + "\n" + fence + "cyclepilot\n{}"))
  assert.deepEqual(receipt("**没跑成**：任务超时"), { outcome: "failed", error: "任务超时" })
  assert.deepEqual(receipt("FAILED: busy"), { outcome: "failed", error: "busy" })
  assert.deepEqual(receipt("没事可做: 已经完成"), { outcome: "nothing", summary: "已经完成" })
  assert.deepEqual(receipt("**已完成**"), { outcome: "done", summary: "已完成" })
  assert.equal(receipt("a".repeat(499) + "🌊").summary.length, 499)
  assert.equal(failure({ error: "🌊" + "b".repeat(499) }).error.length, 499)
})
test("Prompts include only allowed event metadata, deduplicate events and gate output event types", () => {
  const event = {
    type: "order.refund",
    subject: "orders#401",
    sourceName: "订单",
    summary: "private",
    detail: "secret",
    link: "https://orders.example/401",
  }
  const job = {
    run: 4,
    rule: { title: "order-{id}", name: "test", skill: "read-order" },
    context: { events: [event, event], tags: ["ops"] },
    session: "xyz",
  }
  const text = instructions(job, "ctx")
  assert.ok(text.startsWith("order-401\nCyclePilot"))
  assert.equal(text.split("order.refund").length, 2)
  assert.doesNotMatch(text, /private|secret|"events"/)
  assert.match(text, /tags/)
  assert.match(text, /重新读取/)
  const allowed = instructions(
    { ...job, rule: { ...job.rule, emits: { source: "a", types: ["audit.closed"] } } },
    "ctx",
  )
  assert.match(allowed, /audit.closed/)
})
test("Claude background task only finalizes when drained and preserves the last actionable block", () => {
  const value = mark({ notice: [{ title: "report", text: "done" }] })
  const stream = (...events: any[]) => events.map((x) => JSON.stringify(x)).join("\n")
  const work = (active: boolean) => ({
    type: "system",
    subtype: "background_tasks_changed",
    tasks: active ? [{}] : [],
  })
  const result = (text: string) => ({
    type: "result",
    subtype: "success",
    num_turns: 1,
    session_id: "s",
    result: text,
  })
  const prefix = stream(work(true), result("phase 1\n" + value))
  assert.equal(claude.read(prefix, null, "").text, undefined)
  assert.equal(claude.read(prefix, 1, "").text, undefined)
  assert.equal(claude.read(prefix + "\n" + stream(work(false)), null, "").finished, true)
  assert.equal(
    claude.read(prefix + "\n" + stream(work(false), { type: "assistant" }), null, "").text,
    undefined,
  )
  const final = claude.read(prefix + "\n" + stream(work(false), result("没事可做：已同步")), 0, "")
  assert.deepEqual(receipt(final.text!), {
    outcome: "nothing",
    summary: "已同步",
    notice: [{ title: "report", text: "done" }],
  })
  assert.equal(claude.read(JSON.stringify([result("ok")]), 0, "").text, "ok")
  const failed = claude.read(stream({ ...result("server error"), is_error: true }), 1, "")
  assert.ok(failed.started)
})
test("Codex quota only comes from a failed turn and elapsed local times stay in the past", () => {
  const err = "You've hit your usage limit. Try again at Jan 2nd, 2026 3:15 PM."
  const data = JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: err } })
  const fail = (message: string) => data + "\n" + JSON.stringify({ type: "turn.failed", error: { message } })
  assert.equal(codex.read(fail("disconnect"), 1, "").limitedUntil, undefined)
  assert.equal(codex.read(fail(err), 1, "").limitedUntil, new Date(2026, 0, 2, 15, 15).toISOString())
  const when = codex.read(fail(err), 1, "").limitedUntil
  if (Date.now() > Date.parse(when!))
    assert.equal(failure({ error: err, limitedUntil: when }).limitedUntil, undefined)
})
test(
  "Windows resolves npm shims without evaluating shell expansions",
  { skip: process.platform !== "win32" },
  (t) => {
    const root = mkdtempSync(join(tmpdir(), "cyclepilot npm & 中文 "))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const expect = 'a "quote" %PATH% & hello \n中文'
    const script = "process.stdout.write(process.argv[2])"
    const bin = join(root, "node_modules", "npm", "bin")
    mkdirSync(bin, { recursive: true })
    for (const name of ["npm", "npx"]) {
      writeFileSync(join(bin, name + "-cli.js"), script)
      writeFileSync(
        join(root, name + ".cmd"),
        "SET ENTRY=%~dp0\\node_modules\\npm\\bin\\" + name + '-cli.js\r\n"%NODE%" "%ENTRY%" %*\r\n',
      )
    }
    writeFileSync(join(root, "agent.cjs"), script)
    writeFileSync(join(root, "agent.cmd"), 'node "%~dp0\\agent.cjs" %*')
    for (const name of ["npm", "npx", "agent"]) {
      const [exe, ...args] = executable([join(root, name + ".cmd"), expect])
      const child = spawnSync(exe, args, { encoding: "utf8", windowsHide: true })
      assert.equal(child.stdout, expect)
    }
    assert.throws(() => executable([process.execPath, "x".repeat(33000)]), /Skill/)
  },
)
test("Desktop CLI discovery skips empty directories and sorts by executable time", (t) => {
  const root = mkdtempSync(join(tmpdir(), "cyclepilot-app-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = (n: number) => join(root, "OpenAI", "Codex", "bin", "v" + n)
  for (const n of [1, 2, 3]) {
    mkdirSync(path(n), { recursive: true })
    if (n === 3) continue
    const p = join(path(n), "codex.exe")
    writeFileSync(p, "")
    utimesSync(p, 100 * n, 100 * n)
  }
  assert.deepEqual(desktopPrograms(root), [join(path(2), "codex.exe"), join(path(1), "codex.exe")])
})

const fake = (mode: string) => {
  const mock = [
    "const send=x=>console.log(JSON.stringify({jsonrpc:'2.0',...x}))",
    "const chunk=(update)=>send({method:'session/update',params:{sessionId:'abc',update}})",
    "const text=(value,id)=>chunk({sessionUpdate:'agent_message_chunk',messageId:id,content:{type:'text',text:value}})",
    "require('node:readline').createInterface({input:process.stdin}).on('line',line=>{",
    "const {id,method,params}=JSON.parse(line)",
    "if(method==='initialize')send({id,result:{protocolVersion:1,agentCapabilities:{sessionCapabilities:{resume:{}}}}})",
    "if(method==='session/resume'){" + mode + "}",
    "if(method==='session/prompt'){text('skip');text('A\\u2028B','m');chunk({sessionUpdate:'agent_thought_chunk'});text('C\\u2029D','m');send({id,result:{stopReason:'end_turn'}})}",
    "})",
  ].join("\n")
  const turn: Turn = {
    cwd: process.cwd(),
    command: [process.execPath, "-e", mock],
    folder: ".",
    contextFile: "ctx",
    session: "abc",
    resume: "abc",
    access: "read",
    prompt: "read",
  }
  const [exe, ...args] = acp.command(turn)
  const p = spawnSync(exe, args, { encoding: "utf8", windowsHide: true, timeout: 6000 })
  return acp.read(p.stdout, p.status, p.stderr)
}
test("ACP keeps Unicode separators and does not split a message with the same ID", () => {
  assert.equal(fake("send({id,result:{}})").text, "A\u2028BC\u2029D")
})
test("ACP transport and busy-session errors keep the old session. Explicit refusal can open a new session", () => {
  const refused = fake("send({id,error:{code:-32600,message:'已过期'}})")
  assert.equal(refused.started, false)
  for (const mode of [
    "process.exit(2)",
    "send({id,error:{code:-32600,message:'使用中',data:{reason:'thread_active_writer'}}})",
  ]) {
    const item = fake(mode)
    assert.equal(item.session, "abc")
    assert.ok(item.started)
    assert.ok(item.error)
  }
})
