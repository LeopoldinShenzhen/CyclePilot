import { createHash, createHmac, timingSafeEqual } from "node:crypto"
import { check, identifier } from "../protocol/validate.ts"
import { keyOf, type Ledger } from "./store.ts"
export const hash = (value: string) => createHash("sha256").update(value).digest("hex")
export const sign = (key: Buffer, ...parts: any[]) =>
  createHmac("sha256", key)
    .update(keyOf(...parts))
    .digest("base64url")
export function same(a: string, b: string) {
  const x = Buffer.from(a),
    y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}
export function grant(db: Ledger, role: string, name: string, key: string) {
  identifier(name)
  check(["worker", "source", "owner", "channel"].includes(role), "无效角色")
  check(key?.length > 0, "缺少密钥")
  const id = keyOf(role, name),
    digest = hash(key),
    old = db.get("key", id)
  if (old?.digest === digest) return
  check(!old && !db.get("auth", digest), "名称或密钥已使用", 409)
  db.set("key", id, { name, role, digest, createdAt: db.at })
  db.set("auth", digest, { role, name })
}
export function revoke(db: Ledger, role: string, name: string) {
  const id = keyOf(role, name),
    old = db.get("key", id)
  if (!old) return false
  db.set("key", id, undefined)
  db.set("auth", old.digest, undefined)
  return true
}
