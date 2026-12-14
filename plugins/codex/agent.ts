import { checkProgram, records, presets, type Agent, type Reading } from "../../worker/agents.ts"

export function resetTime(message: string, now = new Date()) {
  if (!/hit your usage limit|usage limit (?:reached|exceeded)/i.test(message)) return
  const date = message.match(
    /try again at\s+((?:[a-z]{3,9}\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}\s+)?\d{1,2}:\d\d(?:\s*[ap]m)?)/i,
  )?.[1]
  if (date) {
    const today = /^\d/.test(date)
    const str =
      (today ? now.toDateString() + " " : "") +
      date.replace(/(\d)(st|nd|rd|th)\b/i, "$1").replace(/(\d)([ap]m)/i, "$1 $2")
    const when = new Date(str)
    if (Number.isFinite(+when)) return when.toISOString()
  }
  return new Date(+now + 3600000).toISOString()
}
export default {
  check(program) {
    return checkProgram(program ?? "codex", ["login", "status"])
  },
  link(id) {
    return "codex://threads/" + encodeURIComponent(id)
  },
  command(turn) {
    const args = [
      turn.program ?? "codex",
      "exec",
      ...(turn.resume ? ["resume"] : []),
      "--json",
      "--skip-git-repo-check",
      "-c",
      "sandbox_mode=" + JSON.stringify(presets[turn.access]),
      "-c",
      'approval_policy="never"',
    ]
    if (turn.model) args.push("-m", turn.model)
    if (turn.effort) args.push("-c", "model_reasoning_effort=" + JSON.stringify(turn.effort))
    if (turn.tier) args.push("-c", "service_tier=" + JSON.stringify(turn.tier))
    if (turn.resume) args.push(turn.resume)
    const context =
      "本次由后台 codex exec 启动。网页操作只可使用本轮已经提供的浏览器工具或规则、Skill 指定的入口。桌面应用的浏览器连接可能不可用，切勿自行连接其他浏览器。业务结果与回执由本轮完成。"
    return [...args, context + "\n\n" + turn.prompt]
  },
  read(stdout, code, stderr) {
    const result: Reading = {}
    let text = "",
      problem = ""
    for (const e of records(stdout)) {
      switch (e.type) {
        case "thread.started":
          result.session = e.thread_id
          break
        case "turn.started":
          result.started = true
          break
        case "item.started":
          if (e.item?.type && e.item.type !== "error") result.started = true
          break
        case "item.completed":
          if (e.item?.type === "agent_message") {
            text = e.item.text
            result.started = true
          }
          break
        case "error":
          problem = e.message
          break
        case "turn.failed":
          result.error = e.error?.message || problem || "Codex 执行失败"
          result.finished = true
          break
        case "turn.completed":
          result.finished = true
          result.started = true
          if (e.usage)
            result.sessionUsage = {
              input: e.usage.input_tokens,
              cached: e.usage.cached_input_tokens,
              output: e.usage.output_tokens,
            }
          if (text?.trim()) result.text = text.trim()
          else result.error = "Codex 未返回回答"
          break
      }
    }
    if (code !== null && !result.finished)
      result.error = problem || stderr.trim() || "Codex 退出前没有完成本轮"
    if (result.error) {
      const until = resetTime(result.error + " " + stderr)
      if (until) result.limitedUntil = until
    }
    return result
  },
} satisfies Agent
