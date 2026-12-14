function check(text: string, limit: number, bytes = false) {
  if ((bytes ? Buffer.byteLength(text) : text.length) > limit)
    throw new Error("消息长度超过平台限制 " + limit)
  return text
}

export function payload(platform: string, text: string, link?: string | null) {
  const all = text + (link ? "\n\n" + link : "")
  switch (platform) {
    case "slack":
      return {
        text: check(all.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"), 40000),
        mrkdwn: false,
        unfurl_links: false,
        unfurl_media: false,
      }
    case "discord":
      return { content: check(all, 2000), allowed_mentions: { parse: [] } }
    case "dingtalk":
      return { msgtype: "text", text: { content: check(all, 20000, true) }, at: { isAtAll: false } }
    case "wecom": {
      const literal = text
        .replace(/[\x60<>\[\]()_*~#]/g, (v) => String.fromCharCode(v.charCodeAt(0) + 65248))
        .replace(/https?:\/\/[\w:/.?=%&+-]+/gi, (url) => "[打开链接](" + url + ")")
      const content = literal + (link ? "\n\n[点击处理](" + link + ")" : "")
      return { msgtype: "markdown", markdown: { content: check(content, 2048, true) } }
    }
    default:
      throw new Error("不支持的 Webhook 模板")
  }
}

export function substitute(input: any, text: string): any {
  if (typeof input === "string") return input.replaceAll("{text}", () => text)
  if (Array.isArray(input)) return input.map((v) => substitute(v, text))
  if (input && typeof input === "object")
    return Object.fromEntries(Object.entries(input).map(([k, v]) => [k, substitute(v, text)]))
  return input
}
