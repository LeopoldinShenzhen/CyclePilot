import { checkProgram, records, type Agent, type Reading } from "../../worker/agents.ts"

export default {
  check(program) {
    return checkProgram(program ?? "claude", ["auth", "status"])
  },
  link(session) {
    return "claude://resume?session=" + encodeURIComponent(session)
  },
  command(t) {
    const mode = ({ read: "plan", edit: "acceptEdits", full: "bypassPermissions" } as const)[t.access]
    const args = [
      t.program ?? "claude",
      "--output-format",
      "stream-json",
      "--verbose",
      "--permission-mode",
      mode,
      "--add-dir",
      t.folder,
    ]
    if (t.model) args.push("--model", t.model)
    if (t.effort) args.push("--effort", t.effort)
    args.push(t.resume ? "--resume" : "--session-id", t.resume ?? t.session, "-p", t.prompt)
    return args
  },
  read(stdout, code, stderr) {
    const out: Reading = {}
    let active = false,
      last: any,
      reset = 0,
      marked = ""
    let stream = stdout
    if (stdout.trimStart().startsWith("[")) {
      try {
        stream = JSON.parse(stdout)
          .map((event: any) => JSON.stringify(event))
          .join("\n")
      } catch {}
    }
    for (const event of records(stream)) {
      if (event.session_id) out.session = event.session_id
      if (event.subtype === "init" || ["assistant", "user"].includes(event.type)) {
        out.started = true
        last = undefined
      }
      if (event.subtype === "background_tasks_changed") active = !!event.tasks?.length
      if (event.type === "rate_limit_event")
        reset = Number(event.rate_limit_info?.resetsAt ?? event.rate_limit_info?.resets_at)
      if (event.type === "result") {
        last = event
        if (event.num_turns > 0) out.started = true
        if (typeof event.result === "string") {
          const marker = [...event.result.matchAll(/^[ \t]*\x60{3}cyclepilot\b/gim)].at(-1)
          if (marker) marked = event.result.slice(marker.index)
        }
      }
    }
    if (last && (!active || code === 0)) {
      out.finished = true
      const u = last.usage
      if (u)
        out.usage = {
          input:
            (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
          output: u.output_tokens,
          cached: u.cache_read_input_tokens,
        }
      if (typeof last.total_cost_usd === "number") out.sessionUsage = { cost: last.total_cost_usd }
      if (last.subtype === "success" && !last.is_error && last.result?.trim()) {
        const text = last.result.trim()
        const own = /^[ \t]*\x60{3}(?:cyclepilot|json)\b/im.test(text)
        out.text = !own && marked ? text + "\n" + marked : text
        out.started = true
      } else {
        out.error = last.errors?.join("\n") || last.result || last.subtype || "Claude Code 未返回回答"
        if (last.api_error === "usage_limit_reached" || last.error === "usage_limit_reached")
          out.limitedUntil = new Date(
            reset > 0 && reset < 1e11 ? reset * 1000 : Date.now() + 3600000,
          ).toISOString()
      }
    } else if (code !== null) out.error = stderr.trim() || "Claude Code 未留下执行结果"
    return out
  },
} satisfies Agent
