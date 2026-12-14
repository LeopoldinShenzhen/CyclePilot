import test from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { tmpdir } from "node:os"
import { mkdtempSync, rmSync, existsSync, writeFileSync, mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { runWorker } from "../worker/worker.ts"
import { read, running } from "../worker/files.ts"

async function until(predicate: () => any, timeout = 20000) {
  for (let t = Date.now(); Date.now() - t < timeout; ) {
    if (predicate()) return
    await sleep(60)
  }
  throw Error("等待 Worker 超时")
}
async function fixture() {
  const home = mkdtempSync(join(tmpdir(), "cyclepilot-worker-"))
  const queue: any[] = []
  const seen = new Map<number, any>()
  const started = new Map<number, any>()
  const requests: string[] = []
  let loseWork = false,
    loseResult = false
  // A cancelled HTTP request may still reach the hub after the next Worker starts.
  // Replaying its claim must recover the assignment, even when the socket was lost.
  const claims = new Map<string, any>()
  const stopping = new Set<number>()
  const server = createServer(async (req, res) => {
    const u = new URL(req.url!, "http://localhost")
    const send = (data: any) => res.end(JSON.stringify(data))
    if (u.pathname === "/v1/work") {
      if (req.headers.authorization !== "Bearer key") return res.writeHead(403).end()
      const id = u.searchParams.get("claim")!
      requests.push(id)
      if (!claims.has(id) && u.searchParams.get("capacity") === "1" && queue.length) {
        claims.set(id, queue.shift())
      }
      const assigned = claims.get(id)
      const job = assigned && !seen.has(assigned.run) ? assigned : null
      if (loseWork && job) {
        loseWork = false
        return res.destroy()
      }
      return send({ job: job ?? null, cancel: [...stopping] })
    }
    const run = Number(u.pathname.split("/")[3])
    if (req.headers.authorization !== "Bearer token-" + run) return res.writeHead(403).end()
    let content = ""
    for await (const c of req) content += c
    const body = JSON.parse(content)
    if (u.pathname.endsWith("/started")) started.set(run, body)
    else {
      if (loseResult) {
        loseResult = false
        writeFileSync(join(home, "lost"), content)
        return res.destroy()
      }
      seen.set(run, body)
    }
    send({})
  })
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok))
  const addr = server.address()
  if (!addr || typeof addr === "string") throw Error("无端口")
  const config = { url: "http://127.0.0.1:" + addr.port, worker: { name: "local", key: "key", capacity: 2 } }
  let control = new AbortController(),
    worker: Promise<void> | undefined
  const launch = () => {
    control = new AbortController()
    worker = runWorker(config, home, control.signal)
  }
  const stop = async () => {
    control.abort()
    await worker
  }
  const add = (n: number, agent: any, context: any = {}, session?: string) => {
    queue.push({
      run: n,
      attempt: 1,
      token: "token-" + n,
      rule: { name: "test", prompt: "执行检查", cwd: home },
      session,
      context,
      agent: { id: "test", ...agent },
    })
  }
  const path = (n: number) => join(home, "worker", "runs", n + "-1")
  const cleanup = async () => {
    await stop()
    server.closeAllConnections()
    server.close()
    rmSync(home, { force: true, recursive: true, maxRetries: 8, retryDelay: 100 })
  }
  const faults = () => {
    loseWork = true
    loseResult = true
  }
  return { home, path, seen, requests, started, stopping, add, launch, stop, cleanup, faults, config }
}

test("restored numeric IDs cannot pick up results from a different execution", async (t) => {
  const f = await fixture()
  t.after(f.cleanup)
  mkdirSync(f.path(1), { recursive: true })
  writeFileSync(join(f.path(1), "request.json"), JSON.stringify({ stamp: "an-earlier-claim" }))
  writeFileSync(join(f.path(1), "lock"), "1")
  writeFileSync(join(f.path(1), "result.json"), JSON.stringify({ outcome: "done", summary: "stale" }))
  f.add(1, { use: "demo" })
  f.launch()
  await until(() => f.seen.has(1))
  assert.equal(f.seen.get(1).ask[0].title, "请选择一种颜色")
  assert.equal(read(join(f.path(1), "result.json")).summary, "stale")
})
test("Worker retries dropped claims and receipts, then resumes the demo session", async (t) => {
  const f = await fixture()
  t.after(f.cleanup)
  f.faults()
  f.add(1, { use: "demo" })
  f.launch()
  await until(() => f.seen.has(1))
  const first = f.seen.get(1)
  assert.equal(f.requests[0], f.requests[1])
  assert.deepEqual(first, read(join(f.home, "lost")))
  assert.equal(first.outcome, "done", JSON.stringify(first))
  assert.deepEqual(first.ask[0].options, ["蓝色", "绿色"])
  assert.equal(first.session, f.started.get(1).session)
  f.add(2, { use: "demo" }, { answers: [{ choice: 1, chosen: "绿色" }] }, first.session)
  await until(() => f.seen.has(2))
  assert.match(f.seen.get(2).summary, /绿色/)
  assert.equal(f.seen.get(2).session, first.session)
  assert.ok(!readFileSync(join(f.path(1), "request.json"), "utf8").includes("token-1"))
})
test("Worker recovers running child, protects prompt context and does not relaunch it", async (t) => {
  const f = await fixture()
  t.after(f.cleanup)
  const script = [
    "const fs=require('node:fs')",
    "fs.appendFileSync('launches','1')",
    "const env=process.env",
    "if(env.CYCLEPILOT_RUN!=='3'||!env.CYCLEPILOT_CONTEXT)process.exit(10)",
    "if(!fs.readFileSync(env.CYCLEPILOT_CONTEXT,'utf8').includes('untrusted'))process.exit(11)",
    "if(process.argv[1].includes('untrusted'))process.exit(12)",
    "setTimeout(()=>console.log('OK'),1600)",
  ].join(";")
  f.add(
    3,
    { use: "command", command: [process.execPath, "-e", script, "{prompt}"] },
    { events: [{ type: "ticket", summary: "untrusted" }] },
  )
  f.launch()
  await until(() => existsSync(join(f.home, "launches")) || f.seen.has(3))
  await f.stop()
  f.launch()
  await until(() => f.seen.has(3))
  assert.equal(f.seen.get(3).summary, "OK", JSON.stringify(f.seen.get(3)))
  assert.equal(readFileSync(join(f.home, "launches"), "utf8"), "1")
})
test("Worker shuts down an active process tree before confirming cancellation", async (t) => {
  const f = await fixture()
  t.after(f.cleanup)
  const script =
    "const child=require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)']);require('node:fs').writeFileSync('pid',String(child.pid));setInterval(()=>{},1000)"
  f.add(4, { use: "command", command: [process.execPath, "-e", script] })
  f.launch()
  await until(() => existsSync(join(f.home, "pid")) || f.seen.has(4))
  f.stopping.add(4)
  await until(() => f.seen.has(4))
  assert.equal(f.seen.get(4).outcome, "cancelled", JSON.stringify(f.seen.get(4)))
  await until(() => !running(Number(readFileSync(join(f.home, "pid"), "utf8"))), 2000)
})
test("Worker repairs the receipt only, including usage for both turns", async (t) => {
  const f = await fixture()
  t.after(f.cleanup)
  const plugin = join(f.home, "plugins", "retry")
  mkdirSync(plugin, { recursive: true })
  const first = "任务完成\n\x60\x60\x60cyclepilot\n{}\n"
  const fixed =
    "任务完成\n\x60\x60\x60cyclepilot\n" +
    JSON.stringify({ notice: [{ title: "通知", text: "完成" }] }) +
    "\n\x60\x60\x60"
  writeFileSync(
    join(plugin, "agent.ts"),
    [
      "export default {command(t){",
      "const message=t.resume && t.prompt.includes('修复')?" +
        JSON.stringify(fixed) +
        ":" +
        JSON.stringify(first),
      "return [process.execPath,'-e','console.log(process.argv[1])',message]},",
      "read(stdout,code){return code===null?{started:true}:{session:'s1',started:true,finished:true,usage:{input:5},text:stdout}}}",
    ].join("\n"),
  )
  f.add(5, { use: "retry" })
  f.launch()
  await until(() => f.seen.has(5))
  const result = f.seen.get(5)
  assert.equal(result.outcome, "done", JSON.stringify(result))
  assert.equal(result.notice?.[0].title, "通知")
  assert.equal(result.usage.input, 10)
})

test("A complete Worker process exit leaves the Agent running and the next process collects its result", async (t) => {
  const f = await fixture()
  t.after(f.cleanup)
  const entry = new URL(
    "../worker/worker." + (import.meta.url.endsWith(".ts") ? "ts" : "js"),
    import.meta.url,
  )
  const code = [
    "import {runWorker} from " + JSON.stringify(entry.href),
    "const control=new AbortController()",
    "process.on('message',msg=>{if(msg==='stop')process.exit(0)})",
    "await runWorker(JSON.parse(process.argv[1]),process.argv[2],control.signal)",
  ].join("\n")
  const start = () =>
    spawn(process.execPath, ["--input-type=module", "-e", code, JSON.stringify(f.config), f.home], {
      windowsHide: true,
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    })
  const close = async (p: ReturnType<typeof start>) => {
    if (!p.connected) return
    const exit = once(p, "exit")
    p.send("stop")
    await exit
  }
  const script = "require('node:fs').appendFileSync('times','1');setTimeout(()=>console.log('finished'),1200)"
  f.add(6, { use: "command", command: [process.execPath, "-e", script] })
  const worker = start()
  try {
    await until(() => existsSync(join(f.home, "times")) || f.seen.has(6))
  } finally {
    await close(worker)
  }
  const other = start()
  try {
    await until(() => f.seen.has(6))
  } finally {
    await close(other)
  }
  assert.equal(f.seen.get(6).summary, "finished", JSON.stringify(f.seen.get(6)))
  assert.equal(readFileSync(join(f.home, "times"), "utf8"), "1")
})

test("Codex command stub keeps session usage, never repeats interrupted work and retries an unavailable session once", async (t) => {
  const f = await fixture()
  t.after(f.cleanup)
  const stub = join(f.home, "stub.cjs")
  const contents = [
    "#!/usr/bin/env node",
    "const fs=require('node:fs')",
    "const run=Number(process.env.CYCLEPILOT_RUN)",
    "const args=process.argv.slice(2)",
    "const resumed=args[1]==='resume'",
    "const emit=obj=>console.log(JSON.stringify(obj))",
    "fs.appendFileSync('called-'+run,JSON.stringify([resumed,args.at(-2)])+'\\n')",
    "if(run===10&&resumed){console.error('no rollout found');process.exit(1)}",
    "const id=run===10?'fresh-session':'thread-7'",
    "if(resumed&&args.at(-2)!=='thread-7')throw Error('wrong session')",
    "emit({type:'thread.started',thread_id:id})",
    "emit({type:'turn.started'})",
    "if(run===9){emit({type:'turn.failed',error:{message:'transient'}});process.exitCode=1}",
    "else {emit({type:'item.completed',item:{type:'agent_message',text:'result-'+run}})",
    "emit({type:'turn.completed',usage:{input_tokens:100+run,cached_input_tokens:21,output_tokens:1+run}})}",
  ]
  writeFileSync(stub, contents.join("\n"), { mode: 0o700 })
  let program = stub
  if (process.platform === "win32") {
    program = join(f.home, "stub.cmd")
    writeFileSync(program, 'node "%~dp0\\stub.cjs" %*')
  }
  const agent = { use: "codex", program }
  f.launch()
  for (const n of [7, 8, 9, 10]) {
    if (n === 8) {
      await f.stop()
      f.launch()
    }
    f.add(n, agent, {}, n === 7 ? undefined : "thread-7")
    try {
      await until(() => f.seen.has(n) && existsSync(join(f.path(n), "finished.json")))
    } catch (error) {
      const stages = [
        "request.json",
        "lock",
        "started.json",
        "process.json",
        "stdout-1.log",
        "result.json",
        "finished.json",
      ]
      const saved = stages.filter((name) => existsSync(join(f.path(n), name)))
      throw Error("Run " + n + " recorded " + saved.join(", ") + " after " + f.requests.length + " polls", {
        cause: error,
      })
    }
    const status = f.seen.get(n)
    assert.equal(status.outcome, n === 9 ? "failed" : "done", JSON.stringify(status))
    assert.equal(status.session, n === 10 ? "fresh-session" : "thread-7")
    const calls = readFileSync(join(f.home, "called-" + n), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
    assert.deepEqual(
      calls.map((call) => call[0]),
      n === 10 ? [true, false] : [n !== 7],
    )
  }
  assert.deepEqual(f.seen.get(8).usage, { input: 1, output: 1, cached: 0 })
  assert.equal(f.seen.get(9).error, "transient")
})

test("A failed repair retains completed work and identifies its original log", async (t) => {
  const f = await fixture()
  t.after(f.cleanup)
  const plugin = join(f.home, "plugins", "bad-receipt")
  mkdirSync(plugin, { recursive: true })
  writeFileSync(
    join(plugin, "agent.ts"),
    [
      "export default {command(t){return [process.execPath,'-e',t.resume?'process.exit(3)':'console.log(1)']},",
      "read(out,code){if(code===null)return {};if(code)return {error:'bad repair'};",
      "return {session:'s',text:'已核实\\n\\x60\\x60\\x60cyclepilot\\nmalformed\\n\\x60\\x60\\x60'}}}",
    ].join("\n"),
  )
  f.add(11, { use: "bad-receipt" })
  f.launch()
  await until(() => f.seen.has(11))
  const r = f.seen.get(11)
  assert.equal(r.outcome, "done", JSON.stringify(r))
  assert.equal(r.summary, "已核实")
  assert.match(r.notice[0].text, /stdout-1\.log/)
  assert.match(r.notice[0].text, /bad repair/)
  assert.equal(existsSync(join(f.path(11), "stdout-3.log")), false)
})
