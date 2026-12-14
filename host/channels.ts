import { existsSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { setTimeout as delay } from "node:timers/promises"
import type { ChannelContext, Hub } from "../plugins/channel.ts"
export type { Card, ChannelContext, Hub } from "../plugins/channel.ts"

function client(origin: string, key: string, signal: AbortSignal): Hub {
  async function request(path: string, data?: object) {
    const response = await fetch(origin.replace(/\/$/, "") + "/v1/cards/" + path, {
      method: data ? "POST" : "GET",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: data && JSON.stringify(data),
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(65000)]),
    })
    if (!response.ok) throw new Error("CyclePilot HTTP " + response.status)
    return await response.json()
  }
  return {
    nextCard: (wait = 50) => request("next?wait=" + wait),
    delivered: (id, version, ref) => request(id + "/delivered", { version, ref }),
    failed: (id, version, error) => request(id + "/failed", { version, error }),
    answer: (id, answer) => request(id + "/answer", answer),
  }
}

export async function runChannels(config: any, home: string, signal: AbortSignal) {
  await Promise.all(
    Object.keys(config.channels ?? {}).map(async (name) => {
      const { key, use = name, ...options } = config.channels[name]
      const log = (message: string) => console.error("[CyclePilot/" + name + "]", message)
      if (!/^[a-zA-Z0-9][\w.-]*$/.test(use) || !key) return log("通道名称或密钥无效")
      const path = ["channel.ts", "channel.js"]
        .map((p) => join(home, "plugins", use, p))
        .find((p) => existsSync(p))
      const builtin = new URL(
        "../plugins/" + use + "/channel." + (import.meta.url.endsWith(".ts") ? "ts" : "js"),
        import.meta.url,
      )
      while (!signal.aborted) {
        const controller = new AbortController()
        const scope = AbortSignal.any([signal, controller.signal])
        try {
          const plugin: (context: ChannelContext) => Promise<void> = (
            await import(path ? pathToFileURL(path).href : builtin.href)
          ).default
          await plugin({ options, log, signal: scope, hub: client(config.url, key, scope) })
          if (!signal.aborted) log("通道已退出，30 秒后重启")
        } catch (error) {
          if (!signal.aborted) log(String(error).replaceAll(key, "[redacted]").slice(0, 350))
        } finally {
          controller.abort()
        }
        if (!signal.aborted) await delay(30000, undefined, { signal }).catch(() => {})
      }
    }),
  )
}
