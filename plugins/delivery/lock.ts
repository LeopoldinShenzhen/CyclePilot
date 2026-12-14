import { randomUUID } from "node:crypto"
import { closeSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

export async function exclusive<T>(file: string, task: () => Promise<T>, timeout = 180000): Promise<T> {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const identity = JSON.stringify({ pid: process.pid, id: randomUUID() })
  const deadline = Date.now() + timeout
  for (;;) {
    try {
      const fd = openSync(file, "wx", 0o600)
      try {
        writeFileSync(fd, identity)
      } finally {
        closeSync(fd)
      }
      break
    } catch (error: any) {
      if (error.code !== "EEXIST") throw error
      try {
        const old = readFileSync(file, "utf8")
        let expired = false
        if (old) {
          const pid = JSON.parse(old).pid
          if (Number.isSafeInteger(pid) && pid > 0) {
            try {
              process.kill(pid, 0)
            } catch (e: any) {
              expired = e.code === "ESRCH"
            }
          }
        } else expired = Date.now() - statSync(file).mtimeMs > 30000
        if (expired && readFileSync(file, "utf8") === old) unlinkSync(file)
      } catch {}
      if (Date.now() > deadline) throw new Error("等待交付锁超时")
      await delay(150 + Math.random() * 200)
    }
  }
  try {
    return await task()
  } finally {
    if (readFileSync(file, "utf8") === identity) unlinkSync(file)
  }
}
