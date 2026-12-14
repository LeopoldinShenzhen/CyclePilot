import {
  readFileSync,
  writeFileSync,
  renameSync,
  mkdirSync,
  openSync,
  closeSync,
  readSync,
  fstatSync,
} from "node:fs"
import { randomUUID, createHash } from "node:crypto"
import { join, dirname } from "node:path"
import { addUsage, type Usage, type Reading } from "./agents.ts"

export function save(file: string, data: unknown) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const temp = file + "." + randomUUID() + ".tmp"
  writeFileSync(temp, JSON.stringify(data), { mode: 0o600, flush: true })
  renameSync(temp, file)
}
export function read(file: string) {
  try {
    return JSON.parse(readFileSync(file, "utf8"))
  } catch (e: any) {
    if (e.code === "ENOENT") return null
    throw e
  }
}
export function running(pid?: number) {
  if (!pid || !Number.isSafeInteger(pid) || pid < 1) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e: any) {
    return e.code === "EPERM"
  }
}

// Keep session headers and recent output accessible even for very verbose CLI tools.
export function sample(file: string) {
  const fd = openSync(file, "r")
  try {
    const size = fstatSync(fd).size
    const readPart = (start: number, length: number) => {
      const buf = Buffer.alloc(length)
      const n = readSync(fd, buf, 0, length, start)
      return buf.toString("utf8", 0, n)
    }
    if (size <= 2 * 1024 * 1024) return readPart(0, size)
    return (
      readPart(0, 65536).replace(/[^\n]*$/, "") +
      "\n" +
      readPart(size - 1536 * 1024, 1536 * 1024).replace(/^[^\n]*\n/, "")
    )
  } finally {
    closeSync(fd)
  }
}

function usageFile(home: string, agent: string, session: string) {
  const id = createHash("sha256")
    .update(JSON.stringify([agent, session]))
    .digest("hex")
  return join(home, "worker", "usage", id + ".json")
}
export function baseline(home: string, agent: string, resume: string | null): Usage | null {
  return resume ? (read(usageFile(home, agent, resume)) ?? {}) : null
}
export function account(
  home: string,
  agent: string,
  resume: string | null,
  reading: Reading,
  total: Usage,
  startUsage = baseline(home, agent, resume),
) {
  addUsage(total, reading.usage)
  if (!reading.session || !reading.sessionUsage) return
  const file = usageFile(home, agent, reading.session)
  const old = resume === reading.session ? startUsage : null
  const measured = addUsage({}, reading.sessionUsage)
  const changes: Usage = {}
  for (const key of Object.keys(measured) as (keyof Usage)[]) {
    const start = old === null ? 0 : old[key]
    if (typeof start === "number" && measured[key]! >= start) changes[key] = measured[key]! - start
  }
  save(file, measured)
  addUsage(total, changes)
}
