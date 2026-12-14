export type Options = {
  url: string
  owner?: string
  source?: { name: string; key: string }
  worker?: { name: string; key: string }
  [key: string]: any
}
export type Payload = Record<string, any>
export class Hub {
  options: Options
  constructor(options: Options) {
    this.options = options
  }
  async request(
    path: string,
    body?: Payload,
    key: string | null | undefined = this.options.owner,
    method?: string,
  ): Promise<any> {
    if (!key && path !== "/healthz") throw new Error("本机缺少此操作的授权密钥")
    let res: Response
    try {
      res = await fetch(this.options.url.replace(/\/+$/, "") + path, {
        method: method ?? (body ? "POST" : "GET"),
        headers: {
          ...(key ? { Authorization: "Bearer " + key } : {}),
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      })
    } catch (err) {
      throw new Error("无法连接 " + this.options.url + "，请检查 cyclepilot up 是否正在运行", { cause: err })
    }
    const text = await res.text()
    let out: any
    try {
      out = text ? JSON.parse(text) : {}
    } catch {
      out = { error: text.slice(0, 500) }
    }
    if (!res.ok)
      throw new Error(
        String(res.status) + " · " + (out.error?.message ?? out.error ?? out.message ?? res.statusText),
      )
    return out
  }
  async call(tool: string, args: Payload) {
    const { rule, run, card, before, ...data } = args
    const id = (x: any) => {
      if (!Number.isSafeInteger(x) || x < 1) throw new Error("需要正整数编号")
      return String(x)
    }
    switch (tool) {
      case "status":
        return this.request("/v1/state" + (before ? "?before=" + id(before) : ""))
      case "runs": {
        const q = new URLSearchParams()
        q.set("limit", "20")
        if (before) q.set("before", id(before))
        if (rule) q.set("rule", String(rule))
        try {
          const result = await this.request("/v1/runs?" + q)
          if (!Array.isArray(result.runs)) throw Error("中台未返回轮次列表")
          if (result.runs.length <= 20) return result
          const runs = result.runs.slice(0, 20)
          return { ...result, runs, nextBefore: runs.at(-1).id ?? runs.at(-1).run, hasMore: true }
        } catch (error) {
          if (!(error instanceof Error) || !/^404\b/.test(error.message)) throw error
        }
        // Earlier servers exposed completed work only through state snapshots.
        const found = new Map<number, Payload>()
        let cursor = before
        for (;;) {
          const page = await this.request("/v1/state" + (cursor ? "?before=" + id(cursor) : ""))
          for (const item of page.runs ?? []) {
            const n = item.id ?? item.run
            if (!Number.isSafeInteger(n) || (before && n >= before) || (rule && item.rule !== rule)) continue
            if (!item.finishedAt && !["done", "nothing", "cancelled"].includes(item.state)) continue
            found.set(n, item)
          }
          if (found.size > 20 || !page.nextBefore || (cursor && page.nextBefore >= cursor)) break
          cursor = page.nextBefore
        }
        const ordered = [...found.keys()].sort((x, y) => y - x)
        return {
          runs: ordered.slice(0, 20).map((n) => found.get(n)),
          nextBefore: ordered.length > 20 ? ordered[19] : null,
          hasMore: ordered.length > 20,
        }
      }
      case "why":
        return this.request("/v1/runs/" + id(run) + "/why")
      case "stop":
        return this.request("/v1/runs/" + id(run) + "/cancel", {})
      case "answer":
      case "resolve":
        return this.request("/v1/cards/" + id(card) + "/" + tool, data)
      case "emit":
        return this.request("/v1/events", data, this.options.source?.key ?? null)
      case "tell":
      case "ask":
        return this.request(
          "/v1/tell",
          data,
          (data.task ? this.options.worker : this.options.source)?.key ?? null,
        )
      case "run":
      case "pause":
      case "resume":
      case "replay":
        if (!rule || typeof rule !== "string") throw new Error("请指定规则名")
        return this.request("/v1/rules/" + encodeURIComponent(rule) + "/" + tool, data)
      default:
        throw new Error("未知工具 " + tool)
    }
  }
}
