import { createHash, timingSafeEqual } from "node:crypto"

export interface Envelope {
  headers: Record<string, string | undefined>
  body: string | Buffer
  secret: string
}

export function authenticate(value: string | undefined, expected: string) {
  const digest = (v: string) => createHash("sha256").update(v).digest()
  if (!expected || !value || !timingSafeEqual(digest(value), digest(expected))) {
    throw new Error("Invalid webhook signature")
  }
}

function crop(value: unknown, max: number) {
  return String(value ?? "")
    .slice(0, max)
    .replace(/[\ud800-\udbff]$/, "")
}

export function normalize(
  name: string,
  action: string,
  repo: string,
  number: unknown,
  id: string | undefined,
  body: Buffer,
  summary: unknown,
  detail: unknown,
  url: unknown,
) {
  if (!name || !repo) throw new Error("Missing webhook event or repository")
  const suffix = Number.isSafeInteger(number) ? "#" + number : ""
  const subject = String(repo).replace(/[^a-zA-Z0-9_.:/@-]/g, "-") + suffix
  const type = [name, action].filter(Boolean).join(".")
  if (subject.length > 100 || !/^[a-zA-Z0-9_.-]{1,64}$/.test(type))
    throw new Error("Unsupported event metadata")
  return {
    id: id || createHash("sha256").update(type).update(body).digest("hex"),
    type,
    subject,
    summary: crop(summary, 200),
    detail: crop(detail, 4000),
    ...(typeof url === "string" && /^https?:\/\/[!-~]+$/.test(url) && url.length <= 500 ? { link: url } : {}),
  }
}
