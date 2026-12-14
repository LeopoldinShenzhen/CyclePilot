import { createHmac } from "node:crypto"
import { authenticate, normalize, type Envelope } from "../source.ts"

export function translate(headers: Envelope["headers"], body: Buffer, secret: string) {
  const signature = secret && "sha256=" + createHmac("sha256", secret).update(body).digest("hex")
  authenticate(headers["x-hub-signature-256"], signature)
  const name = headers["x-github-event"]
  if (name === "ping") return null
  if (!name) throw new Error("Missing GitHub event")
  const data = JSON.parse(body.toString())
  const issue = data.issue ?? data.pull_request
  const item =
    data.comment ?? data.review ?? issue ?? data.release ?? data.head_commit ?? data.workflow_run ?? {}
  return normalize(
    name,
    data.action,
    data.repository?.full_name,
    issue?.number ?? data.number,
    headers["x-github-delivery"],
    body,
    item.title ?? item.body ?? item.message ?? item.name ?? name,
    item.body ?? item.message,
    item.html_url ?? data.compare ?? issue?.html_url ?? data.repository?.html_url,
  )
}

export default function github(input: Envelope) {
  const event = translate(input.headers, Buffer.from(input.body), input.secret)
  return event ? [event] : []
}
