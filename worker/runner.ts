import { randomUUID } from "node:crypto"
import { spawn, spawnSync } from "node:child_process"
import { openSync, closeSync, existsSync, mkdirSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { setTimeout as pause } from "node:timers/promises"
import { homePath, executable, loadAgent, type Turn, type Reading, type Agent, type Usage } from "./agents.ts"
import { receipt, repair, failure, instructions, conclusion } from "./contract.ts"
import { account, baseline, save, read, sample } from "./files.ts"

async function execute(turn: Turn, plugin: Agent, id: number, deadline: number): Promise<Reading> {
  const location = (name: string) => join(turn.folder, name)
  const out = location("stdout-" + id + ".log"),
    err = location("stderr-" + id + ".log")
  const [program, ...args] = executable(plugin.command(turn), turn.cwd)
  const stdout = openSync(out, "w", 0o600),
    stderr = openSync(err, "w", 0o600)
  const windows = process.platform === "win32"
  const child = (() => {
    try {
      return spawn(program, args, {
        cwd: turn.cwd,
        windowsHide: true,
        detached: !windows,
        stdio: ["ignore", stdout, stderr],
      })
    } finally {
      closeSync(stdout)
      closeSync(stderr)
    }
  })()
  let code: number | null = null,
    closed = false,
    problem = "",
    finishedAt = 0,
    joined = "",
    started = false
  const stopped = new Promise<void>((done) => {
    child.once("error", (e) => {
      problem = e.message
      closed = true
      done()
    })
    child.once("exit", (value) => {
      code = value ?? 1
      closed = true
      done()
    })
  })
  if (child.pid) save(location("process.json"), { pid: child.pid, id })
  const group = -(child.pid ?? 0)
  async function terminate() {
    const pid = child.pid
    if (!pid) return
    if (windows) {
      if (!closed) {
        spawnSync("taskkill.exe", ["/F", "/T", "/PID", String(pid)], {
          windowsHide: true,
          timeout: 8000,
          stdio: "ignore",
        })
        if (!closed) child.kill("SIGKILL")
      }
    } else {
      try {
        process.kill(group, "SIGTERM")
      } catch {}
      const limit = Date.now() + 10000
      while (Date.now() < limit) {
        try {
          process.kill(group, 0)
        } catch {
          break
        }
        await pause(100)
      }
      try {
        process.kill(group, "SIGKILL")
      } catch {}
    }
    await stopped
  }
  try {
    for (;;) {
      if (existsSync(location("cancel"))) {
        await terminate()
        return { started: true, error: "已取消" }
      }
      if (!closed && Date.now() > deadline) {
        await terminate()
        return {
          started: true,
          session: joined || undefined,
          error: "执行已超过 " + (turn.agent?.timeout ?? 180) + " 分钟，已终止进程",
        }
      }
      let r: Reading = {}
      if (problem) return { started: true, error: problem }
      try {
        r = plugin.read(sample(out), code, sample(err))
        if (!r || typeof r !== "object") throw Error("插件未返回有效状态")
      } catch (e) {
        if (closed)
          return { started: true, error: "Agent 输出解析失败 " + String(e), session: joined || undefined }
        r = {}
      }
      started ||= !!r.started
      if (r.session && r.session !== joined) {
        joined = r.session
        const link = plugin.link?.(joined)
        save(location("started.json"), { session: joined, ...(link ? { link } : {}) })
      }
      if (r.finished) finishedAt ||= Date.now()
      else finishedAt = 0
      if (closed || (finishedAt && Date.now() - finishedAt > 30000)) {
        if (!closed) await terminate()
        if (!r.text?.trim() && !r.error) r.error = "Agent 结束且没有可用回复"
        if (joined) r.session = joined
        if (r.started === undefined) r.started = started
        return r
      }
      await pause(200)
    }
  } finally {
    if (!closed) await terminate()
  }
}

async function perform(dir: string, home: string, job: any, deadline: number) {
  const { agent, rule } = job
  const name = agent.use ?? agent.id
  const plugin = await loadAgent(name, home)
  const contextFile = join(dir, "context.json")
  save(contextFile, job.context)
  // Windows Codex uses a separate account for its restricted shell. Grant read
  // on this run's data file alone, never the directory containing credentials.
  if (name === "codex" && process.platform === "win32" && agent.access !== "full") {
    spawnSync("icacls.exe", [contextFile, "/grant", "CodexSandboxUsers:(R)"], {
      timeout: 5000,
      windowsHide: true,
      stdio: "ignore",
    })
  }
  // Only the public job and isolated context reach the child.
  process.env.CYCLEPILOT_CONTEXT = contextFile
  process.env.CYCLEPILOT_RUN = String(job.run)
  const usage: Usage = {}
  let resume: string | null = job.session || null
  let prompt = instructions(job, contextFile)
  let fallback = false,
    repairs = 0,
    original = "",
    issue = ""
  function finish(result: any) {
    if (resume) result.session = resume
    if (Object.keys(usage).length) result.usage = usage
    return result
  }
  let originalLog = ""
  for (let index = 1; ; index++) {
    if (existsSync(join(dir, "cancel"))) return finish({ outcome: "cancelled" })
    const turn: Turn = {
      prompt,
      agent,
      rule,
      resume,
      session: resume ?? randomUUID(),
      contextFile,
      folder: dir,
      access: agent.access ?? "edit",
      cwd: resolve(homePath(rule.cwd)),
      command: agent.command,
      program: agent.program,
      model: agent.model,
      effort: agent.effort,
      tier: agent.tier,
    }
    let r: Reading
    const checkpoint = baseline(home, agent.id ?? name, resume)
    try {
      r = await execute(turn, plugin, index, deadline)
    } catch (e) {
      r = { error: String(e), started: true }
    }
    account(home, agent.id ?? name, resume, r, usage, checkpoint)
    if (existsSync(join(dir, "cancel"))) return finish({ outcome: "cancelled" })
    if (r.error) {
      if (repairs) {
        issue = r.error
        break
      }
      if (resume && !r.started && !r.limitedUntil && !fallback) {
        fallback = true
        resume = null
        continue
      }
      resume = r.session ?? resume
      return finish(failure(r))
    }
    resume = r.session ?? resume
    const text = r.text ?? ""
    try {
      return finish(receipt(text))
    } catch (e) {
      issue = String(e)
      originalLog ||= join(dir, "stdout-" + index + ".log")
      original ||= text
      if (!resume || repairs >= 2 || Date.now() > deadline) break
      repairs++
      prompt = repair(issue)
    }
  }
  return finish({
    ...conclusion(original),
    notice: [
      {
        title: "回执未生效",
        text: "本轮保留原结论。请核对 " + originalLog + " 中的输出。\n" + issue.slice(0, 1200),
      },
    ],
  })
}

async function main() {
  const [dir, home] = process.argv.slice(2)
  for (const key in process.env) if (/^CYCLEPILOT_/i.test(key)) delete process.env[key]
  const write = (file: string, value: any) => save(join(dir, file), value)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    writeFileSync(join(dir, "lock"), String(process.pid), { flag: "wx", mode: 0o600 })
  } catch (e: any) {
    if (e.code === "EEXIST") return
    throw e
  }
  write("supervisor.json", { pid: process.pid })
  try {
    const { job, deadline } = read(join(dir, "request.json"))
    const result = await perform(dir, home, job, deadline)
    write("result.json", result)
  } catch (e) {
    write("result.json", failure({ error: String(e) }))
  }
}
if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) await main()
