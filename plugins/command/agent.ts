import { exitReason, type Agent } from "../../worker/agents.ts"
export default {
  command(turn) {
    if (!turn.command?.length) throw Error("请给 command 指定程序和参数")
    const fields: Record<string, string> = {
      context: turn.contextFile,
      prompt: turn.prompt,
      cwd: turn.cwd,
      model: turn.model ?? "",
      effort: turn.effort ?? "",
    }
    return turn.command.map((arg) =>
      arg.replace(/\{(context|prompt|cwd|model|effort)\}/g, (_, key) => fields[key]),
    )
  },
  read(stdout, code, stderr) {
    if (code === null) return { started: true }
    if (code) return { started: true, error: exitReason(code, stderr || stdout) }
    return stdout.trim()
      ? { started: true, finished: true, text: stdout.trim() }
      : { started: true, error: "命令没有返回内容" }
  },
} satisfies Agent
