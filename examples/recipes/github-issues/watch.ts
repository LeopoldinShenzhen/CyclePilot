import { command, read, respond } from "../runtime.ts"
import { join } from "node:path"

export function issueEvents(issues: any[]) {
  if (!Array.isArray(issues)) throw Error("Issue 列表格式不正确")
  return issues.slice(0, 100).map((item) => {
    if (
      !Number.isSafeInteger(item.number) ||
      !/^https:\/\/[a-z0-9.-]+\/[\w.-]+\/[\w.-]+\/issues\/\d+$/i.test(item.url)
    )
      throw Error("Issue 缺少有效编号或地址")
    const link = new URL(item.url)
    return {
      type: "issue.opened",
      subject: "#" + item.number,
      id: "issue-" + link.host + link.pathname,
      summary: String(item.title ?? "").slice(0, 190),
      detail: String(item.body ?? "").slice(0, 3800),
      link: item.url,
    }
  })
}
if (import.meta.main) {
  const sample = process.argv.includes("--sample")
  const args = process.argv.slice(2).filter((x) => x !== "--sample")
  const issues = sample
    ? read(join(import.meta.dirname, "sample.json"))
    : JSON.parse(
        command([
          "gh",
          "issue",
          "list",
          ...(args[0] ? ["--repo", args[0]] : []),
          ...(args[1] ? ["--search", args[1]] : []),
          "--state",
          "open",
          "--limit",
          "100",
          "--json",
          "number,title,url,body",
        ]),
      )
  const events = issueEvents(issues)
  console.log(respond("核对 " + events.length + " 个未关闭的 Issue", events))
}
