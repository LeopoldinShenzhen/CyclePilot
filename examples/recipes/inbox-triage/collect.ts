import { read } from "../runtime.ts"
import { inbox, weekly, snapshot } from "../lark.ts"
import { join } from "node:path"
import { collect } from "../runtime.ts"

export function unread(sources: any[], now: number) {
  const unique = new Map<string, object>()
  for (const { label, data } of sources) {
    if (!Array.isArray(data)) throw Error("邮件来源必须返回数组")
    for (const letter of data) {
      const at = Date.parse(letter.receivedAt)
      if (!letter.id || !letter.unread || !Number.isFinite(at) || at < now - 86400000 || at > now) continue
      unique.set(label + "/" + letter.id, {
        label,
        id: letter.id,
        from: letter.from,
        subject: letter.subject,
        receivedAt: letter.receivedAt,
        text: String(letter.text ?? "").slice(0, 5000),
      })
    }
  }
  return [...unique.values()]
}

if (import.meta.main) {
  const run = process.argv[2] === "--snapshot"
  const source = (run ? process.argv[4] : process.argv[2]) ?? process.env.CYCLEPILOT_INBOX_SOURCES
  const path = source ?? join(import.meta.dirname, "sources.json")
  const load = () => {
    const config = read(path)
    if (!config.sources) return inbox(config)
    return {
      sample: !source,
      messages: unread(collect(path), source ? Date.now() : Date.parse("2026-01-02T00:00:00Z")),
      scanned: { complete: true },
    }
  }
  if (run) console.log(snapshot("inbox", read(process.argv[3]), load))
  else console.log(JSON.stringify(load(), null, 2))
}
