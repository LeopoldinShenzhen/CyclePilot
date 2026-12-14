import { execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  accessSync,
  constants,
  statSync,
} from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve, delimiter, extname } from "node:path"
import { createInterface } from "node:readline/promises"
import { installService } from "../host/service.ts"

export const HOME = resolve(process.env.CYCLEPILOT_HOME || join(homedir(), ".cyclepilot"))
export const CONFIG = join(HOME, "config.json")
export const RULES = resolve(process.env.CYCLEPILOT_RULES || join(HOME, "rules.json"))
const code = resolve(import.meta.dirname, "..")
export const ROOT = existsSync(join(code, "package.json")) ? code : dirname(code)
export const PROGRAM = join(
  code,
  "bin",
  import.meta.filename.endsWith(".ts") ? "cyclepilot.ts" : "cyclepilot.js",
)
export const secret = () => randomBytes(32).toString("base64url")
export const readJson = (file: string) => JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""))
export const version: string = readJson(join(ROOT, "package.json")).version
export function config() {
  if (!existsSync(CONFIG)) throw new Error("尚未配置，请运行 cyclepilot init")
  return readJson(CONFIG)
}
export function privateDir(dir: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (process.platform !== "win32") chmodSync(dir, 0o700)
}
export function isRunning() {
  try {
    const pid = Number(readFileSync(join(HOME, "up.pid"), "utf8"))
    if (!Number.isSafeInteger(pid) || pid < 1) return false
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
export async function confirm(prompt: string) {
  if (!process.stdin.isTTY) throw new Error("非交互模式下需显式传入 --yes")
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  try {
    return /^y(es)?$/i.test((await rl.question(prompt + " [y/N] ")).trim())
  } finally {
    rl.close()
  }
}
export function splitCommand(line: string) {
  const words: string[] = []
  let quote = "",
    current = "",
    active = false
  for (const c of line.trim()) {
    if (!quote && /\s/.test(c)) {
      if (active) words.push(current)
      current = ""
      active = false
    } else {
      active = true
      if (quote && c === quote) quote = ""
      else if (!quote && (c === "'" || c === '"')) quote = c
      else current += c
    }
  }
  if (quote) throw new Error("命令中的引号没有闭合")
  if (active) words.push(current)
  if (!words[0] || !words.includes("{prompt}")) throw new Error("--command 需要独立的 {prompt} 参数")
  return words
}
export function resolveProgram(name: string) {
  const direct = /[\\/]/.test(name)
  const dirs = direct ? [""] : (process.env.PATH ?? "").split(delimiter).filter(Boolean)
  const windows = process.platform === "win32"
  const suffixes = windows && !extname(name) ? [".exe", ".com", ".cmd", ".ps1"] : [""]
  const target = /^~[\\/]/.test(name) ? join(homedir(), name.slice(2)) : name
  for (const dir of dirs)
    for (const suffix of suffixes) {
      const candidate = resolve(dir.replace(/^"|"$/g, ""), target + suffix)
      try {
        if (!statSync(candidate).isFile()) continue
        accessSync(candidate, windows ? constants.F_OK : constants.X_OK)
        return direct ? candidate : name
      } catch {}
    }
  return undefined
}
export type Flags = Record<string, string>
export function setup(f: Flags, remote?: string) {
  if (existsSync(CONFIG)) throw new Error("当前目录已有配置，保留现有文件。使用 cyclepilot up 启动")
  const port = Number(f.port ?? "3350")
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("端口范围为 1 到 65535")
  const listen = "127.0.0.1:" + port
  const worker = f.worker ?? "local"
  let settings: any
  let rules: any
  if (remote) {
    const target = new URL(remote)
    if (
      !["http:", "https:"].includes(target.protocol) ||
      target.username ||
      target.password ||
      target.search ||
      target.hash
    )
      throw new Error("请输入 HTTP 或 HTTPS 中台地址")
    if (!f.worker || !f.key) throw new Error("join 需要 --worker 和 --key")
    settings = { url: target.href.replace(/\/$/, ""), worker: { name: worker, key: f.key } }
  } else {
    if (f.command && f.agent) throw new Error("--agent 和 --command 只能指定一个")
    const agents: Record<string, any> = {}
    if (f.command) {
      const command = splitCommand(f.command)
      const program = resolveProgram(command[0])
      if (!program) throw new Error("找不到 " + command[0])
      command[0] = program
      agents.agent = { name: "Custom", worker, use: "command", command }
    } else {
      const choices = f.agent ? [f.agent] : ["codex", "claude"].filter(resolveProgram)
      if (!choices.length) choices.push("demo")
      for (const id of choices) {
        if (!["demo", "codex", "claude", "dsh", "zcode"].includes(id)) throw new Error("未知 Agent " + id)
        if (id !== "demo" && !resolveProgram(id)) throw new Error("找不到程序 " + id)
        agents[id] = { name: id, worker, use: id }
      }
    }
    const to = Object.keys(agents)[0]
    const cwd = join(HOME, "try")
    rules = {
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      sources: { local: { name: "本机" } },
      agents,
      channels: { desktop: { name: "桌面通知" } },
      rules: [
        {
          name: "demo",
          when: { source: "local", types: ["demo.start"] },
          to,
          cwd,
          resume: true,
          prompt:
            "这是一次本地问答试跑。首次收到 demo.start 时，发出一个 ask，询问选择蓝色或绿色，结束本轮。收到回答后，直接报告‘试跑通过’与选定的颜色，结束试跑，无需再提问。不要操作任何外部资源。",
        },
      ],
    }
    settings = {
      url: "http://" + listen,
      hub: { listen },
      owner: secret(),
      source: { name: "local", key: secret() },
      worker: { name: worker, key: secret() },
      channels: { desktop: { use: "desktop", key: secret(), silent: to === "demo" } },
    }
  }
  privateDir(HOME)
  if (process.platform === "win32") {
    const sid = execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "[Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
      ],
      { windowsHide: true, encoding: "utf8" },
    ).trim()
    if (!/^S-1-\d+(?:-\d+)+$/.test(sid)) throw new Error("无法识别当前 Windows 用户")
    execFileSync(
      "icacls.exe",
      [HOME, "/inheritance:r", "/grant:r", "*" + sid + ":(OI)(CI)F", "*S-1-5-18:(OI)(CI)F"],
      { windowsHide: true },
    )
  }
  const save = (file: string, contents: string) => writeFileSync(file, contents, { flag: "wx", mode: 0o600 })
  if (rules) {
    privateDir(join(HOME, "try"))
    if (!existsSync(RULES)) {
      mkdirSync(dirname(RULES), { recursive: true, mode: 0o700 })
      save(RULES, JSON.stringify(rules, null, 2) + "\n")
    }
  }
  if (!existsSync(join(HOME, "secrets.env"))) save(join(HOME, "secrets.env"), "# CyclePilot\n")
  save(CONFIG, JSON.stringify(settings, null, 2) + "\n")
  console.log("CyclePilot · " + settings.url + "\n配置 " + CONFIG)
  if (!f["no-service"]) installService(HOME, PROGRAM)
  else console.log("运行 cyclepilot up 启动" + (remote ? "工作节点" : "，在另一个终端运行 cyclepilot try"))
}
