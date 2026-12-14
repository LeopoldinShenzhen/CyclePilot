import { mkdirSync, readdirSync, existsSync, rmSync } from "node:fs"
import { opendir, stat, rm } from "node:fs/promises"
import { execFile } from "node:child_process"
import { executable } from "./agents.ts"
import { randomUUID, createHash } from "node:crypto"
import { join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { resultInput } from "../protocol/validate.ts"
import { launch } from "./launch.ts"
import { running, save, read } from "./files.ts"
import { failure } from "./contract.ts"

type Active = {
  run: number
  attempt: number
  token: string
  created: number
  firstPid?: number
  reported?: string
  sent?: any
  worker: string
  origin: string
  generation?: string
  claim?: string
}
class RemoteError extends Error {
  status: number
  constructor(status: number, reason: string) {
    super("HTTP " + status + " " + reason.slice(0, 320))
    this.status = status
  }
}
const log = (message: unknown) => console.error("[CyclePilot/worker]", String(message).slice(0, 450))
const valid = (x: number) => Number.isSafeInteger(x) && x > 0

export async function runWorker(config: any, home: string, signal: AbortSignal) {
  const worker = config.worker
  if (!worker?.key) return
  const origin = String(config.url).replace(/\/$/, "")
  const capacity = Math.max(1, Math.min(256, Math.floor(Number(worker.capacity) || 2)))
  home = resolve(home)
  const root = join(home, "worker")
  const spool = join(root, "active"),
    runs = join(root, "runs")
  const slot = (id: number) => join(spool, id + ".json")
  const folder = (entry: Active) =>
    join(
      runs,
      entry.run +
        "-" +
        entry.attempt +
        (entry.generation && /^[a-f0-9]{16}$/.test(entry.generation) ? "-" + entry.generation : ""),
    )
  const claimFile = join(root, "claim.json")
  for (const dir of [runs, spool]) mkdirSync(dir, { recursive: true, mode: 0o700 })
  const active = new Map<number, Active>()
  const pending = read(claimFile)
  let claim: string | undefined =
    pending?.origin === origin && pending.worker === worker.name ? pending.id : undefined
  for (const item of readdirSync(spool)) {
    if (!/^[1-9]\d*\.json$/.test(item)) continue
    const entry: Active = read(join(spool, item))
    if (
      entry &&
      valid(entry.run) &&
      valid(entry.attempt) &&
      entry.origin === origin &&
      entry.worker === worker.name
    )
      active.set(entry.run, entry)
  }
  async function tidy() {
    const threshold = Date.now() - 14 * 86400000
    const keep = new Set([...active.values()].map(folder))
    for await (const e of await opendir(runs)) {
      if (signal.aborted) return
      if (!e.isDirectory() || e.isSymbolicLink() || !/^\d+-\d+(?:-[a-f0-9]{16})?$/.test(e.name)) continue
      const f = join(runs, e.name)
      if (keep.has(f)) continue
      const done = join(f, "finished.json")
      try {
        if ((await stat(done)).mtimeMs < threshold && ![...active.values()].some((a) => folder(a) === f))
          await rm(f, { recursive: true, force: true })
      } catch (e: any) {
        if (e.code !== "ENOENT") log(e)
      }
    }
  }
  let nextCleanup = 0
  const pause = (ms: number) => sleep(ms, undefined, { signal }).catch(() => {})
  async function request(path: string, key: string, body?: any, timeout = 10000) {
    const response = await fetch(origin + "/v1/" + path, {
      method: body ? "POST" : "GET",
      body: body ? JSON.stringify(body) : undefined,
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
    })
    const raw = await response.text()
    if (!response.ok) throw new RemoteError(response.status, raw.replaceAll(key, "[redacted]"))
    return raw ? JSON.parse(raw) : {}
  }
  function begin(work: any) {
    const { token, ...job } = work
    const { run, attempt = 1 } = job
    if (!valid(run) || !valid(attempt) || typeof token !== "string" || !token)
      throw Error("中台下发了无效任务")
    const existing = active.get(run)
    if (existing) {
      if (
        existing.attempt !== attempt ||
        (existing.token !== token && (!existing.claim || existing.claim !== claim))
      )
        throw Error("仍在处理同一轮的较早尝试")
      existing.token = token
      save(slot(run), existing)
      return
    }
    const entry: Active = { run, attempt, token, claim, created: Date.now(), worker: worker.name, origin }
    // Restoring an older database can reuse numeric run IDs. Never submit a
    // previous generation's response under the new claim's token.
    const stamp = createHash("sha256").update(token).digest("hex").slice(0, 16)
    const prior = read(join(folder(entry), "request.json"))
    if (prior && prior.stamp !== stamp) entry.generation = stamp
    const dir = folder(entry)
    const minutes = Number(job.agent.timeout ?? job.rule?.timeout)
    const deadline = Date.now() + (Number.isFinite(minutes) && minutes > 0 ? minutes : 180) * 60000
    save(join(dir, "request.json"), { job, deadline, stamp })
    save(slot(run), entry)
    active.set(run, entry)
    if (!existsSync(join(dir, "lock"))) {
      entry.firstPid = launch(dir, home, job.agent.use !== "demo")
      save(slot(run), entry)
    }
  }
  function retire(entry: Active, status: string) {
    save(join(folder(entry), "finished.json"), { status, at: new Date().toISOString() })
    rmSync(slot(entry.run), { force: true })
    active.delete(entry.run)
  }
  async function monitor(entry: Active) {
    const dir = folder(entry),
      file = (key: string) => join(dir, key + ".json")
    const send = (path: string, data: any) =>
      request("runs/" + entry.run + "/" + path, entry.token, data, 5000)
    const begun = read(file("started"))
    if (!entry.sent && begun?.session && entry.reported !== begun.session) {
      try {
        await send("started", begun)
        entry.reported = begun.session
        save(slot(entry.run), entry)
      } catch (e) {
        if (signal.aborted) return
        if (e instanceof RemoteError && e.status === 400) entry.reported = begun.session
      }
    }
    if (!entry.sent) {
      let result = read(file("result"))
      const pid = read(file("supervisor"))?.pid
      const age = Date.now() - entry.created
      if (!result) {
        const launchError = read(file("launch-error"))?.error
        if (!entry.firstPid && !pid && !launchError && !existsSync(join(dir, "lock"))) {
          const request = read(file("request"))
          if (request && request.deadline > Date.now()) {
            entry.firstPid = launch(dir, home, request.job?.agent?.use !== "demo")
            save(slot(entry.run), entry)
            return
          }
        }
        if (!launchError && (running(pid) || running(entry.firstPid) || age < 2500)) return
        // Never re-launch a process that might already have applied external effects.
        if (running(read(file("process"))?.pid)) return
        result =
          read(file("result")) ?? failure({ error: launchError ?? "本轮进程意外退出，请查看本地运行记录" })
      }
      try {
        resultInput(result)
      } catch (e) {
        result = failure({ error: "输出格式错误 " + String(e) })
      }
      entry.sent = result
      save(slot(entry.run), entry)
    }
    try {
      const response = await send("result", entry.sent)
      if (response?.rejected?.length) save(file("rejected"), response.rejected)
      retire(entry, "accepted")
    } catch (e) {
      if (signal.aborted) return
      if (e instanceof RemoteError && [400, 401, 403, 404, 409, 410, 413, 422].includes(e.status)) {
        log("轮次 " + entry.run + " 未能提交结果 " + e)
        retire(entry, "rejected")
        return
      }
      throw e
    }
  }
  let lastContact = Date.now(),
    lastFailure = 0,
    retry = 500
  let reports = 0
  async function offlineNotice() {
    if (!Array.isArray(worker.unreachable) || !worker.unreachable.length || reports >= 5) return
    reports++
    const message =
      "CyclePilot 工作节点 " + worker.name + " 已有十分钟无法连接中台，请确认网络与中台服务状态。"
    try {
      const [file, ...args] = executable(
        worker.unreachable.map((arg: string) => arg.replaceAll("{text}", () => message)),
      )
      await new Promise<void>((ok, fail) => {
        execFile(file, args, { windowsHide: true, timeout: 5000, signal }, (err) => (err ? fail(err) : ok()))
      })
      reports = 5
    } catch (e) {
      if (!signal.aborted) log("连接中断提醒失败")
    }
  }
  while (!signal.aborted) {
    try {
      if (Date.now() >= nextCleanup) {
        nextCleanup = Date.now() + 3600000
        void tidy().catch(log)
      }
      // A persisted claim must be resolved before using a token from an earlier response.
      if (!claim) {
        // Keep the heartbeat and cancellation channel alive even if one result
        // endpoint is temporarily unavailable.
        const commits = await Promise.allSettled([...active.values()].map(monitor))
        for (const item of commits) {
          if (item.status === "rejected" && Date.now() - lastFailure > 30000) {
            log(item.reason)
            lastFailure = Date.now()
          }
        }
      }
      if (signal.aborted) break
      const free = Math.max(0, capacity - active.size)
      if (!claim && free > 0) {
        claim = randomUUID()
        save(claimFile, { id: claim, origin, worker: worker.name })
      }
      const waiting = active.size === 0
      const params = new URLSearchParams({
        claim: claim ?? randomUUID(),
        running: [...active.keys()].join(","),
        capacity: claim ? "1" : "0",
        wait: waiting ? "50" : "0",
      })
      const response = await request("work?" + params, worker.key, undefined, waiting ? 65000 : 6000)
      lastContact = Date.now()
      reports = 0
      retry = 500
      if (response.job) begin(response.job)
      if (claim) {
        rmSync(claimFile, { force: true })
        claim = undefined
      }
      for (const id of response.cancel ?? []) {
        const task = active.get(id)
        if (task && !existsSync(join(folder(task), "cancel"))) save(join(folder(task), "cancel"), true)
      }
      if (!response.job) await pause(waiting ? 200 : 350)
    } catch (e) {
      if (signal.aborted) break
      if (Date.now() - lastFailure > 30000) {
        log(e)
        lastFailure = Date.now()
      }
      if (
        Date.now() - lastContact >=
        (typeof worker.unreachable === "number" ? worker.unreachable : 600000)
      ) {
        await offlineNotice()
        retry = 10000
      }
      await pause(retry)
      retry = Math.min(10000, retry * 2)
    }
  }
}
