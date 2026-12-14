import { consume, renderText, type ChannelContext } from "../channel.ts"
import { payload, substitute } from "./templates.ts"

export default async function webhook(context: ChannelContext) {
  const { url, platform, body, headers } = context.options
  if (!url || (!platform && !body)) throw new Error("Webhook 需要 url 和 platform 或 body")
  return consume(context, async (card) => {
    if (card.ref) return card.ref
    const words = renderText(platform === "wecom" ? { ...card, options: [] } : card)
    const content = platform
      ? payload(platform, words, card.link)
      : substitute(body, words + (card.link ? "\n\n" + card.link : ""))
    const res = await fetch(url, {
      method: "POST",
      body: JSON.stringify(content),
      headers: { "Content-Type": "application/json", ...headers },
      redirect: "error",
      signal: AbortSignal.any([context.signal, AbortSignal.timeout(15000)]),
    }).catch(() => {
      throw new Error("Webhook 网络请求失败")
    })
    if (!res.ok) throw new Error("Webhook HTTP " + res.status)
    const result = await res.text()
    if (platform === "dingtalk" || platform === "wecom") {
      const info = JSON.parse(result)
      if (info.errcode !== 0) throw new Error("Webhook errcode " + info.errcode)
    }
    if (platform === "slack" && result.trim() !== "ok") throw new Error("Slack 未确认接收")
    return "cyclepilot-" + card.id
  })
}
