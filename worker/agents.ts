import { constants, accessSync, existsSync, readFileSync, statSync, readdirSync, realpathSync } from "node:fs"
import { delimiter, dirname, extname, join, resolve, basename } from "node:path"
import { spawnSync } from "node:child_process"
import { pathToFileURL } from "node:url"
import { homedir } from "node:os"

export interface Turn {
  prompt: string
  session: string
  resume: string | null
  cwd: string
  access: "read" | "edit" | "full"
  contextFile: string
  folder: string
  model?: string
  effort?: string
  tier?: string
  command?: string[]
  program?: string
  agent?: any
  rule?: any
}
export type Usage = Partial<Record<"input" | "output" | "cached" | "cost", number>>
export interface Reading {
  started?: boolean
  finished?: boolean
  error?: string
  text?: string
  session?: string
  usage?: Usage
  sessionUsage?: Usage
  limitedUntil?: string
}
export interface Agent {
  command(turn: Turn): string[]
  read(stdout: string, code: number | null, stderr: string): Reading
  link?(session: string): string
  check?(program?: string): string | null
}
export const suffix = extname(import.meta.filename)
const windows = process.platform === "win32"
export function homePath(path: string) {
  if (path === "~") return homedir()
  return /^~[\\/]/.test(path) ? join(homedir(), path.slice(2)) : path
}
function lookup(name: string, path: string) {
  const prefixes = /[\\/]/.test(name) ? [""] : path.split(delimiter).filter(Boolean)
  const exts = windows && !extname(name) ? [".exe", ".com", ".cmd", ".ps1"] : [""]
  for (const prefix of prefixes)
    for (const ext of exts) {
      const file = resolve(prefix.replace(/^"|"$/g, ""), name + ext)
      try {
        if (!statSync(file).isFile()) continue
        accessSync(file, windows ? constants.F_OK : constants.X_OK)
        return file
      } catch {}
    }
}
const cached = new Map<string, string>()
function list(path: string) {
  try {
    return readdirSync(path)
  } catch {
    return []
  }
}
export function desktopPrograms(local = process.env.LOCALAPPDATA) {
  if (!local) return []
  const candidates = new Map<string, number>()
  const probe = (file: string) => {
    try {
      const stat = statSync(file)
      if (stat.isFile()) candidates.set(file, stat.mtimeMs)
    } catch {}
  }
  const copies = join(local, "OpenAI", "Codex", "bin")
  probe(join(copies, "codex.exe"))
  for (const version of list(copies)) probe(join(copies, version, "codex.exe"))
  const apps = join(local, "Microsoft", "WindowsApps")
  for (const pkg of list(apps).filter((name) => /^OpenAI\.Codex_/i.test(name))) {
    const folder = join(apps, pkg)
    for (const alias of list(folder).filter((name) => /^codex.*\.exe$/i.test(name))) {
      try {
        const target = realpathSync(join(folder, alias))
        const base = target.match(/^(.*[\\/]OpenAI\.Codex_[^\\/]+[\\/]app[\\/]resources)[\\/]/i)?.[1]
        if (base) probe(join(base, "codex.exe"))
      } catch {}
    }
  }
  return [...candidates].sort((a, b) => b[1] - a[1]).map(([file]) => file)
}
export function findProgram(name: string): string | undefined {
  if (!name || name.includes("\0")) return undefined
  name = homePath(name)
  const direct = lookup(name, process.env.PATH ?? "")
  if (!direct && windows && /^codex(\.exe)?$/i.test(name)) return desktopPrograms()[0]
  if (direct || windows || /[\\/]/.test(name)) return direct
  // Only the constant PATH query goes through a shell. Work arguments never do.
  for (const flag of ["-lc", "-ic"]) {
    const shell = process.env.SHELL || "/bin/sh"
    const id = shell + flag
    if (!cached.has(id)) {
      const q = spawnSync(shell, [flag, "printenv PATH"], {
        timeout: 3000,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      })
      cached.set(id, q.stdout?.trim().split("\n").at(-1) ?? "")
    }
    const file = lookup(name, cached.get(id)!)
    if (file) return file
  }
}

export function executable(argv: string[], cwd = process.cwd()): string[] {
  if (!Array.isArray(argv) || !argv[0] || argv.some((arg) => typeof arg !== "string" || arg.includes("\0")))
    throw Error("Agent 需要有效的程序与参数数组")
  const [name, ...args] = argv
  if (windows && argv.reduce((size, arg) => size + arg.length + 1, 0) > 32766)
    throw Error("Windows 命令行太长，请将详细任务放入 Skill 或资料文件，只传路径")
  const path = /[\\/]/.test(name) ? resolve(cwd, homePath(name)) : name
  const file = findProgram(path)
  if (!file) throw Error("找不到程序或没有执行权限 " + name)
  if (windows && /\.(bat|cmd)$/i.test(file)) {
    // Interpret only npm shims pointing at a JS entry or native executable.
    const source = readFileSync(file, "utf8")
    const npm = basename(file)
      .match(/^(npm|npx)\.cmd$/i)?.[1]
      .toLowerCase()
    if (npm && source.toLowerCase().includes(npm + "-cli.js")) {
      const filePath = join(dirname(file), "node_modules", "npm", "bin", npm + "-cli.js")
      if (existsSync(filePath)) return [process.execPath, filePath, ...args]
    }
    for (const item of source.matchAll(/"%(?:~dp0|dp0%)[\\/]?([^"%\r\n]+?)"\s+%\*/gi)) {
      const target = resolve(dirname(file), item[1])
      if (!existsSync(target) || !statSync(target).isFile()) continue
      if (/\.exe$/i.test(target)) return [target, ...args]
      if (
        /\.[cm]?js$/i.test(target) ||
        (!extname(target) && /(?:%_prog%|node(?:\.exe)?)"?\s+$/i.test(source.slice(0, item.index)))
      )
        return [process.execPath, target, ...args]
    }
    throw Error("不执行批处理文本，请使用 node 和脚本路径或可执行文件")
  }
  if (windows && /\.ps1$/i.test(file))
    return ["powershell.exe", "-NoProfile", "-NonInteractive", "-File", file, ...args]
  return [file, ...args]
}
export function checkProgram(name: string, args = ["--version"], required?: string) {
  try {
    const [file, ...rest] = executable([name, ...args])
    const r = spawnSync(file, rest, { encoding: "utf8", windowsHide: true, timeout: 10000 })
    return r.status === 0 && (!required || r.stdout.includes(required))
      ? null
      : name + " 检查失败，请核对版本、安装路径和登录状态"
  } catch (e) {
    return String(e)
  }
}
export async function loadAgent(name: string, home: string): Promise<Agent> {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw Error("Agent 插件名无效")
  const candidates = [
    join(home, "plugins", name, "agent.ts"),
    join(home, "plugins", name, "agent.js"),
    join(import.meta.dirname, "..", "plugins", name, "agent" + suffix),
  ]
  const file = candidates.find((p) => existsSync(p))
  if (!file) throw Error("未安装 Agent 插件 " + name)
  const agent = (await import(pathToFileURL(file).href)).default
  if (typeof agent?.command !== "function" || typeof agent?.read !== "function")
    throw Error("插件必须导出 command 和 read")
  return agent
}
export function* records(stdout: string): Generator<any> {
  for (const line of stdout.split("\n")) {
    if (!line.trimStart().startsWith("{")) continue
    try {
      yield JSON.parse(line)
    } catch {}
  }
}
export const presets = { read: "read-only", edit: "workspace-write", full: "danger-full-access" }
export function exitReason(code: number, stderr: string) {
  return ("退出码 " + code + " " + stderr.trim().slice(-1800)).trim()
}
export function addUsage(total: Usage, value?: Usage) {
  for (const key of ["input", "output", "cached", "cost"] as const) {
    const n = value?.[key]
    if (n !== undefined && Number.isFinite(n) && n >= 0) total[key] = (total[key] ?? 0) + n
  }
  return total
}
