import {
  checkProgram,
  records,
  exitReason,
  presets,
  addUsage,
  type Agent,
  type Reading,
} from "../../worker/agents.ts"

export default {
  check(program) {
    return checkProgram(program ?? "dsh", ["headless", "--help"], "--approval-policy")
  },
  command(turn) {
    const args = [
      turn.program ?? "dsh",
      "headless",
      "--json",
      "--permission-mode",
      presets[turn.access],
      "--approval-policy",
      "never",
    ]
    if (turn.resume) args.push("--session-id", turn.resume)
    return [...args, turn.prompt]
  },
  read(stdout, code, stderr) {
    const out: Reading = {}
    let reason = ""
    for (const event of records(stdout)) {
      if (event.sessionId) {
        out.session = event.sessionId
        out.started = true
      }
      const u = event.usage
      if (event.phase === "step_end" && u)
        out.usage = addUsage(out.usage ?? {}, {
          input: (u.inputTokens ?? 0) + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0),
          output: u.outputTokens,
          cached: u.cacheReadTokens,
        })
      if (event.type === "error") reason = event.message
      if (event.type === "final") {
        out.finished = true
        if (event.reason?.kind === "completed" && event.text?.trim()) out.text = event.text.trim()
        else
          out.error =
            event.reason?.error?.message ||
            reason ||
            "DSH 未完成本轮 (" + (event.reason?.kind ?? "unknown") + ")"
      }
    }
    if (!out.finished && code !== null) out.error = exitReason(code, reason || stderr)
    return out
  },
} satisfies Agent
