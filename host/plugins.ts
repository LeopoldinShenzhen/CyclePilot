import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { check, identifier } from "../protocol/validate.ts"
import { parseEnv } from "node:util"
export async function translate(home: string, adapter: string, source: string, headers: any, body: Buffer) {
  identifier(source)
  identifier(adapter)
  const varName = "CYCLEPILOT_SECRET_" + source.toUpperCase().replaceAll("-", "_")
  const path = join(home, "secrets.env")
  const secret =
    process.env[varName] ?? (existsSync(path) ? parseEnv(readFileSync(path, "utf8"))[varName] : undefined)
  check(secret, "来源密钥未配置", 403)
  const file = ["source.ts", "source.js"]
    .map((p) => join(home, "plugins", adapter, p))
    .find((p) => existsSync(p))
  const uri = file
    ? pathToFileURL(file)
    : new URL(
        "../plugins/" + adapter + "/source." + (import.meta.url.endsWith(".ts") ? "ts" : "js"),
        import.meta.url,
      )
  const mod = await import(uri.href)
  try {
    const result = await (mod.translate
      ? mod.translate(headers, body, secret)
      : mod.default({ headers, body, secret }))
    return Array.isArray(result) ? result : result ? [result] : []
  } catch {
    throw Object.assign(new Error("来源验证失败"), { status: 403 })
  }
}
