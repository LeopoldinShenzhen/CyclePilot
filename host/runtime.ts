import { existsSync, readFileSync, writeFileSync, unlinkSync, mkdirSync, chmodSync, statSync } from "node:fs"
import { join, resolve } from "node:path"
import { randomBytes } from "node:crypto"
import { once } from "node:events"
import { Ledger } from "../kernel/store.ts"
import { Scheduler } from "../kernel/scheduler.ts"
import { grant, hash } from "../kernel/credentials.ts"
import { parseRules } from "../protocol/rules.ts"
import { httpServer } from "./server.ts"
import { runChannels } from "./channels.ts"
import { runWorker } from "../worker/worker.ts"
const now = () => new Date().toISOString()
const database = (home: string) => new Ledger(join(home, "cyclepilot.db"))
export function register(home: string, role: string, name: string, key: string) {
  const db = database(home)
  try {
    db.transaction(now(), "grant", { role, name }, () => grant(db, role, name, key))
  } finally {
    db.close()
  }
}
function bootstrap(db: Ledger, c: any, home: string) {
  const path = join(home, "master.key")
  if (!existsSync(path)) {
    if (db.get("settings", "installed")) throw Error("缺少 master.key，请从备份恢复")
    writeFileSync(path, randomBytes(32).toString("base64url"), { mode: 0o600, flag: "wx" })
  }
  const text = readFileSync(path, "utf8").trim()
  const secret = Buffer.from(text, "base64url")
  if (secret.length !== 32 || secret.toString("base64url") !== text)
    throw Error("master.key 损坏，请恢复备份")
  const digest = db.get("settings", "masterDigest")
  if (digest && digest !== hash(text)) throw Error("master.key 与数据库不匹配，请恢复同一份备份")
  if (!db.get("settings", "installed"))
    db.transaction(now(), "install", {}, () => {
      if (c.owner) grant(db, "owner", "local", c.owner)
      for (const role of ["worker", "source"]) if (c[role]) grant(db, role, c[role].name, c[role].key)
      for (const [name, opt] of Object.entries<any>(c.channels ?? {})) grant(db, "channel", name, opt.key)
      db.set("settings", "installed", true)
      db.set("settings", "masterDigest", hash(text))
    })
  return secret
}
function lock(file: string) {
  const guard = file + ".acquire"
  const acquire = () => writeFileSync(guard, String(process.pid), { flag: "wx", mode: 0o600 })
  try {
    acquire()
  } catch (e: any) {
    if (e.code !== "EEXIST") throw e
    const info = statSync(guard, { throwIfNoEntry: false })
    if (info) {
      if (Date.now() - info.mtimeMs < 60000) throw Error("CyclePilot 正在启动")
      unlinkSync(guard)
    }
    acquire()
  }
  try {
    if (existsSync(file)) {
      const pid = Number(readFileSync(file, "utf8"))
      let active = Number.isSafeInteger(pid) && pid > 0
      if (active)
        try {
          process.kill(pid, 0)
        } catch (e: any) {
          if (e.code === "ESRCH") active = false
        }
      if (active) throw Error("CyclePilot 正在运行 PID " + pid)
      unlinkSync(file)
    }
    writeFileSync(file, String(process.pid), { flag: "wx", mode: 0o600 })
  } finally {
    if (readFileSync(guard, "utf8") === String(process.pid)) unlinkSync(guard)
  }
}
export async function up(home: string, config: any, signal: AbortSignal) {
  mkdirSync(home, { recursive: true, mode: 0o700 })
  if (process.platform !== "win32") chmodSync(home, 0o700)
  const file = join(home, "up.pid")
  lock(file)
  const scope = new AbortController(),
    stop = AbortSignal.any([scope.signal, signal])
  let db: Ledger | undefined,
    server: ReturnType<typeof httpServer> | undefined,
    timer: NodeJS.Timeout | undefined
  try {
    if (config.hub) {
      const target = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(config.hub.listen)
      if (!target || !Number(target[2]) || Number(target[2]) > 65535) throw Error("hub.listen 应为 主机:端口")
      db = database(home)
      const secret = bootstrap(db, config, home)
      const publicUrl = String(
        process.env.CYCLEPILOT_PUBLIC_URL ?? config.hub.publicUrl ?? config.url,
      ).replace(/\/+$/, "")
      const s = new Scheduler(db, secret, publicUrl)
      const rules = resolve(process.env.CYCLEPILOT_RULES ?? join(home, "rules.json"))
      let read: string | undefined,
        lastError = ""
      function reload() {
        try {
          const text = readFileSync(rules, "utf8")
          if (text !== read || lastError) {
            const cfg = parseRules(text)
            s.configure(cfg, now())
            read = text
            lastError = ""
          }
        } catch (e: any) {
          if (!s.db.get("settings", "rules")) throw e
          if (lastError !== e.message) {
            lastError = e.message
            console.error("[CyclePilot] 规则未更新", e.message)
            s.change(
              "invalidRules",
              {},
              () => s.card({ title: "配置有误，继续采用上一次规则", text: lastError, key: "config-error" }),
              now(),
            )
          }
        }
      }
      reload()
      s.tick(now())
      const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version
      server = httpServer(s, home, version)
      server.listen(Number(target[2]), target[1].replace(/^\[|\]$/g, ""))
      await once(server, "listening")
      let count = 0
      timer = setInterval(() => {
        try {
          if (++count % 4 === 0) reload()
          s.tick(now())
        } catch (e: any) {
          console.error("[CyclePilot]", e.message)
        }
      }, 300)
      console.log("CyclePilot " + version + " · " + config.url)
    }
    const stopped = new Promise<void>((r) => {
      if (stop.aborted) r()
      else stop.addEventListener("abort", () => r(), { once: true })
    })
    await Promise.all([runChannels(config, home, stop), runWorker(config, home, stop), stopped])
  } finally {
    scope.abort()
    clearInterval(timer)
    if (server) {
      server.closeAllConnections()
      server.close()
    }
    db?.close()
    if (existsSync(file) && readFileSync(file, "utf8") === String(process.pid)) unlinkSync(file)
  }
}
