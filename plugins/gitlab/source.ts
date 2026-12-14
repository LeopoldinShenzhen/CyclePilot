import { authenticate, normalize, type Envelope } from "../source.ts"

export function translate(headers: Envelope["headers"], body: Buffer, secret: string) {
  authenticate(headers["x-gitlab-token"], secret)
  const data = JSON.parse(body.toString())
  const item = data.object_attributes ?? {}
  const number = data.merge_request?.iid ?? data.issue?.iid ?? item.iid
  const message = data.commits?.at(-1)?.message
  return normalize(
    data.object_kind ?? data.event_name,
    item.action,
    data.project?.path_with_namespace,
    number,
    headers["idempotency-key"] || headers["x-gitlab-event-uuid"],
    body,
    item.title ?? item.note ?? message ?? data.ref,
    item.note ?? item.description ?? message,
    item.url ?? data.project?.web_url,
  )
}

export default function gitlab(input: Envelope) {
  return [translate(input.headers, Buffer.from(input.body), input.secret)]
}
