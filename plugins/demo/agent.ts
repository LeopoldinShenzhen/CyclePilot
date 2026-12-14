import { readFileSync } from "node:fs"
import type { Agent } from "../../worker/agents.ts"

export function demonstration(session: string, context: any) {
  const answer = context.answers?.at(-1)
  const choices = ["蓝色", "绿色"]
  const summary = answer
    ? "你选了" + (answer.chosen ?? choices[answer.choice] ?? answer.text) + "，试跑通过。"
    : "等待选择颜色。"
  return {
    session,
    summary,
    outcome: "done",
    ...(!answer
      ? { ask: [{ title: "请选择一种颜色", text: "选好后继续试跑。", options: choices, key: "demo-color" }] }
      : {}),
  }
}
export default {
  command(turn) {
    const result = demonstration(
      turn.resume ?? turn.session,
      JSON.parse(readFileSync(turn.contextFile, "utf8")),
    )
    return [process.execPath, "-e", "console.log(process.argv[1])", JSON.stringify(result)]
  },
  read(stdout, code, stderr) {
    if (code === null) return { started: true }
    if (code) return { started: true, error: stderr }
    const { summary, session, ask } = JSON.parse(stdout)
    return {
      session,
      started: true,
      finished: true,
      text:
        summary +
        (ask
          ? "\n" +
            String.fromCharCode(96).repeat(3) +
            "cyclepilot\n" +
            JSON.stringify({ ask }) +
            "\n" +
            String.fromCharCode(96).repeat(3)
          : ""),
    }
  },
  check() {
    return null
  },
} satisfies Agent
