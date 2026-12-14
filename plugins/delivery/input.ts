import { createHash } from "node:crypto"
import { repository, requireValid } from "./project.ts"

export type Pending = {
  number: number
  head: string
  labelEvent: number
  kind: "pull_request" | "issues" | "unacknowledged"
}
export function pendingEvents(repo: string, list: Pending[], dispatch = false) {
  const prefix = "delivery." + repository(repo).replace("/", ".") + "."
  return list.map((item) => {
    const subject = repo + "#" + item.number
    const id =
      "delivery-" +
      createHash("sha256").update([subject, item.kind, item.labelEvent, item.head].join(":")).digest("hex")
    const type = dispatch
      ? prefix + { pull_request: "pr", issues: "issue", unacknowledged: "unacknowledged" }[item.kind]
      : item.kind + ".labeled"
    return {
      subject,
      id,
      type,
      summary: "GitHub · " + subject,
      link: "https://github.com/" + repo + "/issues/" + item.number,
    }
  })
}
export function subjectNumber(repo: string, context: any) {
  const subjects: string[] = (context.events ?? []).map((e: any) => e.subject)
  if (!subjects.length) {
    for (const item of [...(context.timers ?? []), ...(context.answers ?? [])]) {
      if (!item.about) continue
      try {
        subjects.push(JSON.parse(item.about).subject)
      } catch {}
    }
  }
  const first = subjects[0],
    number = Number(first?.split("#")[1])
  requireValid(
    Number.isSafeInteger(number) &&
      number > 0 &&
      first === repository(repo) + "#" + number &&
      subjects.every((s) => s === first),
    "任务必须对应一个配置仓库内的 PR 或 Issue",
  )
  return number
}

export function bound(value: string, size: number) {
  return value
    .replace(/\0/g, "")
    .slice(0, size)
    .replace(/[\ud800-\udbff]$/, "")
}

export function question(issue: any) {
  const text = String(issue.body ?? "")
    .replace(/^\s*(?:\x60\x60\x60|~~~)[\s\S]*?(?:^\s*(?:\x60\x60\x60|~~~)|(?![\s\S]))/gm, "")
    .split("\n")
    .filter((line) => !/(?:[A-Za-z]:\\|\/(?:Users|home|tmp|var|private)\/|~\/)/.test(line))
    .join("\n")
    .trim()
  return {
    key: "owner-" + issue.number,
    title: bound(issue.title || "需要确认", 200),
    text: [bound(text, 3300), issue.html_url].filter(Boolean).join("\n\n"),
    options: ["同意", "暂缓", "需要更多信息"],
  }
}

export function receipt(summary: string, actions: object = {}) {
  const fence = "\x60\x60\x60"
  const line = bound(summary.replace(/[\n\r]/g, " ").replaceAll(fence, "｀｀｀"), 3200)
  const body = JSON.stringify(actions).replaceAll("\x60", "\\u0060")
  return Object.keys(actions).length ? [line, fence + "cyclepilot", body, fence].join("\n") : line
}

export function hasLabel(issue: any, label: string) {
  return Boolean(issue.labels?.some((entry: any) => (entry.name ?? entry) === label))
}
