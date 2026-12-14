import { join } from "node:path"
import { records, exitReason, suffix, type Agent, type Reading } from "../../worker/agents.ts"

export default {
  command(t) {
    if (!t.command?.length) throw Error("请为 ACP 指定 command 参数")
    const { command, access, cwd, prompt, resume, model, effort } = t
    return [
      process.execPath,
      join(import.meta.dirname, "bridge" + suffix),
      JSON.stringify({ command, access, cwd, prompt, resume, model, effort }),
    ]
  },
  read(stdout, code, stderr) {
    let latest: Reading = {}
    for (const message of records(stdout)) latest = message
    if (code !== null && !latest.finished)
      return { ...latest, started: true, error: exitReason(code, stderr) }
    return latest
  },
} satisfies Agent
