import { resolve, extname, join } from "node:path"
import type { Agent } from "../../worker/agents.ts"

const delivery: Agent = {
  command(turn) {
    const command = turn.command ?? turn.agent?.command
    if (!command?.length) throw new Error("交付 Agent 的 command 需要第一个参数 owner/repo")
    const state = resolve(turn.folder, "..", "..", "delivery")
    return [
      process.execPath,
      join(import.meta.dirname, "run" + extname(import.meta.filename)),
      ...command,
      "--context",
      turn.contextFile,
      "--state-dir",
      state,
    ]
  },
  read(stdout, code, stderr) {
    if (code === null) return {}
    if (code !== 0) return { error: stderr.trim().slice(-1400) || "交付进程异常退出" }
    return { text: stdout.trim(), finished: true }
  },
}
export default delivery
