import { test } from "node:test"
import assert from "node:assert/strict"
import { join } from "node:path"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { spawnSync } from "node:child_process"
import { account } from "../worker/files.ts"
import { instructions, receipt } from "../worker/contract.ts"
import { loadAgent, type Turn, type Usage } from "../worker/agents.ts"
import claude from "../plugins/claude/agent.ts"
import codex, { resetTime } from "../plugins/codex/agent.ts"
import dsh from "../plugins/dsh/agent.ts"
import zcode from "../plugins/zcode/agent.ts"
import command from "../plugins/command/agent.ts"
import acp from "../plugins/acp/agent.ts"
import { permission } from "../plugins/acp/bridge.ts"

const turn: Turn = {
  prompt: "检查 $& {cwd} 中文\n; echo",
  cwd: process.cwd(),
  access: "edit",
  session: "start",
  resume: null,
  contextFile: "context.json",
  folder: ".",
}
const lines = (...events: any[]) => events.map((e) => JSON.stringify(e)).join("\n")
test("Program substitution passes literal arguments, including placeholders inside the prompt", async () => {
  const cmd = command.command({ ...turn, command: ["node", "prefix={prompt}", "{cwd}", "{context}"] })
  assert.deepEqual(cmd, ["node", "prefix=" + turn.prompt, turn.cwd, turn.contextFile])
  assert.equal(command.read("ok", 0, "").text, "ok")
  assert.ok(command.read("log", 1, "error").error)
  await assert.rejects(loadAgent("../bin", turn.cwd))
  assert.equal((await loadAgent("codex", tmpdir())).command, codex.command)
})
test("Only validated receipt fields can change the business outcome", () => {
  const fence = "\x60\x60\x60",
    notice = JSON.stringify({ notice: [{ title: "已完成", text: "任务已结束", fyi: true }] })
  const make = (body: string, kind = "cyclepilot") => "已核实\n" + fence + kind + "\n" + body + "\n" + fence
  assert.equal(receipt("没跑成：超时").outcome, "failed")
  assert.equal(receipt("没事可做：已更新").outcome, "nothing")
  assert.equal(receipt(make(notice)).notice[0].fyi, true)
  assert.throws(() => receipt(make(notice, "json")))
  assert.throws(() => receipt(make('{"outcome":"failed"}')))
  assert.throws(() => receipt(make('{"ask":[{"options":[]}]}')))
  assert.equal(receipt(make('{"items":[1]}', "json")).outcome, "done")
  const job = {
    run: 19,
    context: { events: [{ subject: "org/repo#7", summary: "external-input" }] },
    rule: { name: "demo", title: "pr-{id}" },
  }
  const prompt = instructions(job, "file")
  assert.ok(prompt.startsWith("pr-7"))
  assert.ok(!prompt.includes("external-input"))
})
test("Codex waits for the turn and reports cumulative usage and the reset window", () => {
  const base = lines(
    { type: "thread.started", thread_id: "s" },
    { type: "turn.started" },
    { type: "item.completed", item: { type: "agent_message", text: "ok" } },
  )
  assert.equal(codex.read(base, null, "").text, undefined)
  const final = codex.read(
    base +
      "\n" +
      lines({
        type: "turn.completed",
        usage: { input_tokens: 20, cached_input_tokens: 3, output_tokens: 4 },
      }),
    0,
    "",
  )
  assert.equal(final.session, "s")
  assert.equal(final.text, "ok")
  assert.deepEqual(final.sessionUsage, { input: 20, cached: 3, output: 4 })
  const limit = resetTime("You've hit your usage limit. Try again at 5:17 PM.", new Date(2026, 0, 1, 23))
  assert.equal(limit, new Date(2026, 0, 1, 17, 17).toISOString())
  const argv = codex.command({ ...turn, access: "read", resume: "session", tier: "priority" })
  assert.ok(
    argv.includes('sandbox_mode="read-only"') &&
      argv[2] === "resume" &&
      argv.includes('service_tier="priority"'),
  )
})
test("Session deltas do not estimate unknown or rolled-over counters", (t) => {
  const home = mkdtempSync(join(tmpdir(), "cyclepilot-usage-"))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const total: Usage = {}
  const measure = (input: number) =>
    account(home, "bot", "s", { session: "s", sessionUsage: { input } }, total)
  measure(14)
  assert.deepEqual(total, {})
  measure(19)
  assert.equal(total.input, 5)
  measure(2)
  assert.equal(total.input, 5)
  measure(5)
  assert.equal(total.input, 8)
})
test("Claude stream, DSH step counts and ZCode bundles", () => {
  const answer = {
    type: "result",
    subtype: "success",
    session_id: "s",
    result: "ok",
    total_cost_usd: 0.01,
    usage: { input_tokens: 8, cache_creation_input_tokens: 2, cache_read_input_tokens: 4, output_tokens: 5 },
  }
  const c = claude.read(lines(answer), 0, "")
  assert.deepEqual(c.usage, { input: 14, cached: 4, output: 5 })
  assert.equal(c.sessionUsage?.cost, 0.01)
  assert.ok(claude.command({ ...turn, resume: "s" }).includes("--resume"))
  const bad = claude.read(
    lines({ type: "result", subtype: "error", api_error: "usage_limit_reached" }),
    1,
    "",
  )
  assert.ok(bad.limitedUntil)
  const step = {
    type: "status",
    phase: "step_end",
    usage: { inputTokens: 10, cacheReadTokens: 3, outputTokens: 1 },
  }
  const result = dsh.read(
    lines(step, step, { type: "final", sessionId: "dsh", reason: { kind: "completed" }, text: "ok" }),
    0,
    "",
  )
  assert.deepEqual(result.usage, { input: 26, cached: 6, output: 2 })
  assert.equal(zcode.command({ ...turn, program: "local.cjs" })[0], process.execPath)
  const z = zcode.read(
    JSON.stringify(
      { response: "done", sessionId: "z", usage: { inputTokens: 5, outputTokens: 1, cacheReadTokens: 3 } },
      null,
      2,
    ),
    0,
    "",
  )
  assert.equal(z.text, "done")
  assert.equal(z.session, "z")
  assert.equal(z.usage?.input, 5)
})
test("ACP v1 resumes sessions, ignores replayed history and chooses an offered model", () => {
  const options = [
    { kind: "allow_always", optionId: "a" },
    { kind: "allow_once", optionId: "b" },
    { kind: "reject_once", optionId: "c" },
  ]
  const check = (path: string) =>
    permission("edit", turn.cwd, { kind: "edit", locations: [{ path }] }, options).outcome.optionId
  assert.equal(check("file"), "b")
  assert.equal(check("../outside"), "c")
  const mock = [
    "const send=x=>console.log(JSON.stringify({jsonrpc:'2.0',...x}))",
    "const chunk=text=>send({method:'session/update',params:{sessionId:'abc',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}})",
    "let model='a'",
    "require('node:readline').createInterface({input:process.stdin}).on('line',line=>{",
    "const {id,method,params}=JSON.parse(line)",
    "if(method==='initialize')send({id,result:{protocolVersion:1,agentCapabilities:{loadSession:true}}})",
    "if(method==='session/load'){chunk('history');send({id,result:{models:{currentModelId:'a',availableModels:[{modelId:'b'}]}}})}",
    "if(method==='session/set_model'){model=params.modelId;send({id,result:{}})}",
    "if(method==='session/prompt'){chunk('hello');chunk(model);send({id,result:{stopReason:'end_turn'}})}",
    "})",
  ].join("\n")
  const [exe, ...args] = acp.command({
    ...turn,
    resume: "abc",
    model: "b",
    command: [process.execPath, "-e", mock],
  })
  const p = spawnSync(exe, args, { encoding: "utf8", windowsHide: true, timeout: 10000 })
  const result = acp.read(p.stdout, p.status, p.stderr)
  assert.equal(result.text, "hellob", JSON.stringify(result))
  assert.equal(result.session, "abc")
})
