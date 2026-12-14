import { existsSync, readFileSync, statSync } from "node:fs"
import { join, resolve } from "node:path"
import { parseRules } from "../../protocol/rules.ts"

export const names = [
  "morning-brief",
  "github-issues",
  "ops-alerts",
  "feedback",
  "website-watch",
  "feishu-brief",
  "inbox-triage",
  "browser-handoff",
]
export function prepare(name: string, folder: string) {
  if (!names.includes(name)) throw Error("可用场景 " + names.join(", "))
  const base = join(import.meta.dirname, name)
  const cwd = resolve(folder)
  if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw Error("请提供已存在的工作目录")
  const config = parseRules(readFileSync(join(base, "rules.json"), "utf8"))
  const adapt = (text: string) =>
    import.meta.filename.endsWith(".js") ? text.replaceAll(".ts", ".js") : text
  for (const agent of Object.values<any>(config.agents)) {
    if (agent.use === "command") {
      agent.command = [process.execPath, join(base, adapt(agent.command[1])), ...agent.command.slice(2)]
    }
  }
  for (const rule of config.rules) {
    rule.cwd = cwd
    rule.prompt = adapt(rule.prompt).replaceAll("{recipe}", () => base)
    if (rule.skill) rule.skill = join(base, "SKILL.md")
  }
  return parseRules(JSON.stringify(config))
}
if (import.meta.main) {
  const [name, folder] = process.argv.slice(2)
  if (!folder) throw Error("用法 node examples/recipes/prepare.ts <场景> <工作目录>")
  process.stdout.write(JSON.stringify(prepare(name, folder), null, 2) + "\n")
}
