import { createHash, randomUUID } from "node:crypto"
import { join } from "node:path"
import { read, respond } from "../runtime.ts"
type Site = { id?: string; name?: string; url: string; contains: string; status?: number }
type Check = { ok: boolean; reason: string }
export async function probe(site: Site): Promise<Check> {
  const url = new URL(site.url)
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !site.contains?.trim()
  )
    throw Error("需要有效且不含参数、凭据和片段的网页地址，并指定非空关键字")
  try {
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(20000) })
    if (response.status !== (site.status ?? 200)) {
      await response.body?.cancel()
      return { ok: false, reason: "HTTP " + response.status }
    }
    let bytes = 0
    const chunks: Buffer[] = []
    if (response.body)
      for await (const chunk of response.body) {
        bytes += chunk.length
        if (bytes > 2_000_000) throw Error("页面超过 2 MB")
        chunks.push(Buffer.from(chunk))
      }
    return Buffer.concat(chunks).toString("utf8").includes(site.contains)
      ? { ok: true, reason: "状态与内容正常" }
      : { ok: false, reason: "页面缺少指定文字" }
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : "连接失败" }
  }
}
export function transition(site: Site, prev: boolean | undefined, report: Check) {
  if ((prev ?? true) === report.ok) return []
  const id = createHash("sha256").update(site.url).digest("hex").slice(0, 12)
  return [
    {
      type: report.ok ? "site.recovered" : "site.down",
      id: randomUUID(),
      subject: site.id ?? "site-" + id,
      link: site.url,
      summary: (report.ok ? "站点已恢复" : "站点异常") + " · " + report.reason.slice(0, 170),
    },
  ]
}
export function reportSite(site: Site, open: any[], report: Check) {
  const title = (site.name ?? site.id ?? new URL(site.url).hostname) + " · 网站异常"
  const existing = open.find((c) => c.title === title)
  const events = transition(site, !existing, report)
  if (!events.length) return respond(report.reason, [])
  const body = report.ok
    ? { events, resolve: [{ card: existing.card, reason: "HTTP 状态与关键内容已恢复" }] }
    : { events, notice: [{ title, key: "incident-" + events[0].subject, text: events[0].summary }] }
  const fence = String.fromCharCode(96).repeat(3)
  return report.reason + "\n" + fence + "cyclepilot\n" + JSON.stringify(body) + "\n" + fence
}
if (import.meta.main) {
  const sample = process.argv.includes("--sample")
  const site: Site = read(process.env.CYCLEPILOT_SITE ?? join(import.meta.dirname, "site.json"))
  const context = sample ? {} : read(process.argv[2] ?? process.env.CYCLEPILOT_CONTEXT ?? "context.json")
  const report = sample ? { ok: false, reason: "演练 HTTP 503" } : await probe(site)
  console.log(reportSite(site, context.open ?? [], report))
}
