import { createHash } from "node:crypto"
import type { Finding } from "./review.ts"

const start = "<!-- cyclepilot:review -->"
const end = "<!-- cyclepilot:review:end -->"
const inline = (str: string) =>
  str
    .replace(/\s+/g, " ")
    .replace(/[<>]/g, (s) => (s === "<" ? "＜" : "＞"))
    .replace(/处理[:：]/g, "处理 ")
    .trim()

export interface Ledger {
  head: string
  base: string
  policy: string
  findings: Finding[]
  sessions: (string | undefined)[]
  round: number
  sequence?: number
  snapshot?: string
  reviewers?: string[]
  exempt?: boolean
}

export function fingerprint(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex")
}

function items(ledger: Ledger) {
  let n = 0
  return ledger.findings.map((f) => {
    const prefix = f.level === "低" ? "-" : ++n + "."
    const words =
      prefix +
      " **[" +
      f.level +
      "] " +
      inline(f.title) +
      "**\n\n   触发条件：" +
      inline(f.how) +
      "\n\n   " +
      inline(f.text)
    return f.level === "低" ? words : words + "\n\n   处理："
  })
}

export function addLedger(body: string, ledger: Ledger) {
  const counts = ["高", "中", "低"].map(
    (level) => level + "风险 " + ledger.findings.filter((f) => f.level === level).length + " 条",
  )
  const content = [
    start,
    "## CyclePilot 审查记录",
    "第 " +
      (ledger.sequence ?? ledger.round) +
      " 轮" +
      (ledger.round === 2 ? "复核" : "审查") +
      " · " +
      counts.join("，"),
    (ledger.reviewers ?? []).join(" · "),
    ledger.head,
    "请逐条填写处理说明。无需修改的项目请写「不改」并说明理由。",
    ...items(ledger),
    end,
  ].join("\n\n")
  const first = body.lastIndexOf(start),
    last = body.indexOf(end, first)
  if (first >= 0 && last > first) {
    const old = body.slice(first + start.length, last).trim()
    const archive = "<details>\n<summary>之前的审查记录</summary>\n\n" + old + "\n\n</details>"
    return body.slice(0, first) + archive + "\n\n" + content + body.slice(last + end.length)
  }
  return body.trimEnd() + "\n\n" + content
}

/** Only replies to locally recorded findings are accepted. New PR text cannot grant an exemption. */
export function decisions(body: string, ledger: Ledger): "pending" | "fixed" | "declined" {
  const pos = body.lastIndexOf(start),
    stop = body.indexOf(end, pos)
  if (pos < 0 || stop < pos || body.indexOf(start) !== pos) return "pending"
  const part = body.slice(pos, stop).replace(/\s+/g, " ")
  let at = part.indexOf(ledger.head)
  if (at < 0) return "pending"
  const rows = items(ledger).map((s) => s.replace(/\s+/g, " "))
  let fixed = false
  for (let i = 0; i < rows.length; i++) {
    const begin = part.indexOf(rows[i], at)
    if (begin < 0) return "pending"
    at = begin + rows[i].length
    if (ledger.findings[i].level === "低") continue
    const reply = part.slice(at, i + 1 < rows.length ? part.indexOf(rows[i + 1], at) : undefined).trim()
    if (!reply) return "pending"
    if (!/^不改[\s，,。：:、].+/.test(reply)) fixed = true
  }
  return fixed ? "fixed" : "declined"
}
