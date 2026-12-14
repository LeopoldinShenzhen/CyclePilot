import { read, command } from "../runtime.ts"
import { resolve } from "node:path"

// The owner provisions a fixed command in a private file, never in the incoming event.
export function approved(context: any) {
  const answer = context.answers?.at(-1)
  return !!answer && answer.options?.[answer.choice] === "批准重启" && answer.chosen === "批准重启"
}
if (import.meta.main) {
  if (process.argv.includes("--sample")) {
    console.log("模拟模式，不执行重启。仅接受本轮已批准的卡片和本机固定命令。")
  } else {
    const context = process.argv[2]
    const policy = process.env.CYCLEPILOT_RESTART_POLICY
    if (!context || !policy || !approved(read(resolve(context))))
      throw Error("缺少本轮批准记录或本机重启配置")
    const { restart, verify } = read(resolve(policy))
    if (!Array.isArray(restart) || !Array.isArray(verify) || !restart.length || !verify.length)
      throw Error("配置需要 restart 与 verify 两个命令数组")
    command(restart)
    console.log("已执行一次重启，验证结果 " + command(verify).slice(0, 500))
  }
}
