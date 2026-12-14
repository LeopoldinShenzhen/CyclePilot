import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { read, respond } from "../runtime.ts"
import { createHash } from "node:crypto"

export function handoff(config: any, description: string) {
  const target = new URL(config.url)
  if (
    target.protocol !== "https:" ||
    target.username ||
    target.password ||
    !config.allowedHosts?.includes(target.hostname)
  )
    throw Error("网页域名未授权")
  if (!description.trim() || description.length > 3800) throw Error("请提供需要核对的内容")
  const digest = createHash("sha256")
    .update(target.href + "\n" + description)
    .digest("hex")
  return {
    id: "browser-" + digest,
    type: "browser.request",
    subject: "page-" + digest.slice(0, 12),
    link: target.href,
    summary: "检查指定网页",
    detail: description,
  }
}
export function browserInvocation(config: any, resume?: string): string[] {
  const target = new URL(config.url)
  if (
    !["http:", "https:"].includes(target.protocol) ||
    target.username ||
    target.password ||
    (config.allowedHosts && !config.allowedHosts.includes(target.hostname))
  )
    throw Error("目标不在授权范围内")
  for (const key of ["checks", "allowedActions", "command"]) {
    if (
      !Array.isArray(config[key]) ||
      !config[key].length ||
      config[key].some((value: any) => typeof value !== "string" || !value.trim())
    )
      throw Error("缺少有效的 " + key)
  }
  if (resume !== undefined && !/^[\w.:-]{1,200}$/.test(resume)) throw Error("会话编号无效")
  const task = [
    "仅使用已获授权的浏览器，读取 " + target.href,
    "允许操作 " + config.allowedActions.join("；"),
    "核实项目 " + config.checks.join("；"),
    resume ? "复用已有会话与证据，只补充尚未完成的部分。" : "保留原有标签页。",
    "报告可见证据及阻塞。不要替用户登录。结尾输出 [Codex 会话 ID：实际编号]。",
  ].join("\n")
  return [...config.command, ...(resume ? ["--resume", resume] : []), task]
}
if (import.meta.main && process.argv[2]?.endsWith(".json")) {
  const [file, flag, id, ...more] = process.argv.slice(2)
  if (more.length || (flag !== undefined && (flag !== "--resume" || !id)))
    throw Error("用法 handoff.ts browser.json [--resume 会话编号]")
  const [entry, ...args] = browserInvocation(read(file), id)
  const output = spawnSync(entry, args, { stdio: "inherit", windowsHide: true })
  if (output.error) throw output.error
  process.exitCode = output.status ?? 1
} else if (import.meta.main) {
  const config = read(process.env.CYCLEPILOT_BROWSER ?? join(import.meta.dirname, "browser.json"))
  const text = process.argv.slice(2).join(" ") || "请读取页面标题和正文首句"
  console.log(respond("网页检查请求已准备好", [handoff(config, text)]))
}
