import { resolve } from "node:path"
import { github, type Api } from "./github.ts"
import { pendingEvents, receipt, hasLabel, type Pending } from "./input.ts"
import { needsAttention } from "./handoff.ts"

export async function pending(api: Api, dispatch: boolean) {
  const labels = ["deliver", "ask-owner", ...(dispatch ? ["deliver-attended"] : [])]
  const batches = await Promise.all(labels.map((label) => api.pages("issues?state=all&labels=" + label)))
  const rows = await Promise.all(
    batches.flatMap((issues, i) =>
      issues.map(async (item) => {
        const n = item.number,
          label = labels[i]
        if ((label === "ask-owner") !== (item.pull_request == null)) return null
        if (!item.pull_request && item.state !== "open") return null
        if (label === "deliver-attended" && hasLabel(item, "deliver")) return null
        try {
          const [history, pr] = await Promise.all([
            api.pages("issues/" + n + "/events"),
            item.pull_request ? api.call("pulls/" + n) : undefined,
          ])
          const latest = history.filter((e) => e.event === "labeled" && e.label?.name === label).at(-1)
          if (!latest) return null
          if (label === "deliver-attended") {
            if (!pr) return null
            const status = (await api.pages("commits/" + pr.head.sha + "/statuses")).find(
              (s) => s.context === "delivery",
            )
            if (!needsAttention(pr, status)) return null
          }
          return {
            number: n,
            head: pr?.head.sha ?? "",
            labelEvent: latest.id,
            kind: label === "deliver-attended" ? "unacknowledged" : pr ? "pull_request" : "issues",
          } as Pending
        } catch {
          console.error("暂时无法读取 #" + n + " 的交付标签，下一次轮询将重试")
          return null
        }
      }),
    ),
  )
  return rows.filter((v) => v !== null)
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const args = process.argv.slice(2)
  const dispatch = args[0] === "--dispatch"
  if (dispatch) args.shift()
  if (!args.length) throw new Error("需要指定仓库")
  const events = (
    await Promise.all(
      args.map(async (repo) => pendingEvents(repo, await pending(github(repo), dispatch), dispatch)),
    )
  ).flat()
  if (!events.length) console.log("没事可做：暂时没有需要处理的交付")
  else console.log(receipt("发现 " + events.length + " 个待处理项目", { events: events.slice(0, 256) }))
}
