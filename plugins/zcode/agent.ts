import { checkProgram, exitReason, type Agent, type Reading } from "../../worker/agents.ts"

function command(program = "zcode") {
  return /\.[cm]?js$/i.test(program) ? [process.execPath, program] : [program]
}
export default {
  check(program) {
    const [p, ...args] = command(program)
    return checkProgram(p, [...args, "--version"])
  },
  command(t) {
    const mode = ({ read: "plan", edit: "edit", full: "yolo" } as const)[t.access]
    const args = [...command(t.program), "--mode", mode, "--surface", "terminal", "--no-color", "--json"]
    if (t.resume) args.push("--resume", t.resume)
    return [...args, "-p", t.prompt]
  },
  read(stdout, code, stderr) {
    if (code === null) return stdout.trim() ? { started: true } : {}
    const out: Reading = { started: !/session not found/i.test(stderr) }
    if (code) return { ...out, error: exitReason(code, stderr || stdout) }
    try {
      const item = JSON.parse(stdout.trim().replace(/^[^{]+/, ""))
      out.session = item.sessionId
      out.finished = true
      const u = item.usage
      if (u) out.usage = { input: u.inputTokens, output: u.outputTokens, cached: u.cacheReadTokens }
      if (item.response?.trim()) out.text = item.response.trim()
      else out.error = "ZCode 没有生成回复"
    } catch {
      out.error = "无法读取 ZCode JSON 输出"
    }
    return out
  },
} satisfies Agent
