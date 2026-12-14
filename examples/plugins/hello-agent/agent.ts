import { readFileSync } from "node:fs"

type Turn = { contextFile: string; session: string; resume: string | null }
const fence = "\x60\x60\x60"
export default {
  command(turn: Turn) {
    const info = JSON.parse(readFileSync(turn.contextFile, "utf8"))
    const count = info.events?.length ?? 0
    const payload = {
      session: turn.resume ?? turn.session,
      title: "订单检查结束",
      summary: "本轮检查了 " + count + " 条事件。",
    }
    // The script is constant. All changing values are passed via a separate argument.
    return [process.execPath, "-e", "console.log(process.argv[1])", JSON.stringify(payload)]
  },
  read(stdout: string, code: number | null, stderr: string) {
    if (code === null) return { started: true }
    if (code !== 0) return { started: true, error: stderr || "示例程序未能完成" }
    const { session, title, summary } = JSON.parse(stdout)
    const data = { notice: [{ title, text: summary, fyi: true }] }
    return {
      started: true,
      finished: true,
      session,
      text: [summary, fence + "cyclepilot", JSON.stringify(data), fence].join("\n"),
    }
  },
  check() {
    return null
  },
}
