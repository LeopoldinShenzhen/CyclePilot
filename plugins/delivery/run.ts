import { spawnSync } from "node:child_process"
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { parseArgs } from "node:util"
import { deliver, type Journal, type Options, type Outcome } from "./delivery.ts"
import { github, GitHubUnavailable } from "./github.ts"
import { exclusive } from "./lock.ts"
import { bound, receipt, subjectNumber } from "./input.ts"
import { repository, requireValid } from "./project.ts"
import { handoff, retryData, spendRetry } from "./handoff.ts"

function invoke(command: string, payload: object) {
  const result = spawnSync(command, [], {
    input: JSON.stringify(payload),
    timeout: 15000,
    windowsHide: true,
    stdio: ["pipe", "ignore", "ignore"],
  })
  return result.status === 0
}

export function output(subject: string, outcome: Outcome, notify?: string, state: Journal = {}) {
  const about = JSON.stringify({ subject })
  if (outcome.wait)
    return receipt(outcome.summary, {
      later: [retryData(subject, state)],
    })
  if (outcome.issue) {
    if (!notify) return receipt(outcome.summary, { ask: [{ ...outcome.issue, about }] })
    requireValid(
      invoke(notify, { key: subject + "-owner", text: outcome.issue.title + "\n" + outcome.issue.text }),
      "外部通知失败",
    )
  }
  if (outcome.failed && !outcome.quiet) {
    const key = bound(subject + "-return-" + (outcome.head ?? "current"), 200)
    const text = bound([outcome.summary, outcome.details].filter(Boolean).join("\n\n"), 7900)
    if (!notify)
      return receipt(outcome.summary, { notice: [{ key, title: bound(subject + " 交付退回", 200), text }] })
    requireValid(invoke(notify, { key, text }), "外部通知失败")
  }
  return receipt(outcome.summary) + (outcome.details ? "\n" + outcome.details.replaceAll("\x60", "｀") : "")
}

async function step(options: Options, notify?: string) {
  const { folder, number, repo } = options
  const name = repo + "#" + number
  const api = github(repo, join(folder, "cache"))
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  return exclusive(join(folder, "active.lock"), async () => {
    const journal = join(folder, "journal.json")
    let state: Journal = {}
    try {
      state = JSON.parse(readFileSync(journal, "utf8"))
    } catch (e: any) {
      if (e.code !== "ENOENT") throw e
    }
    state = handoff(name, options.context, state)
    try {
      const result = await deliver(options, state, { api })
      const text = output(name, result, notify, state)
      if (result.acknowledge) {
        const current = await api.call("pulls/" + number)
        if (
          current.head.sha === result.head &&
          current.labels.some((label: any) => label.name === "deliver-attended") &&
          !current.labels.some((label: any) => label.name === "deliver")
        ) {
          await api.call("issues/" + number + "/labels/deliver-attended", "DELETE")
        }
      }
      if (!result.wait) {
        state = { ledger: state.ledger, finished: state.finished }
      }
      return { wait: result.wait, text }
    } catch (error: any) {
      const outage = error instanceof GitHubUnavailable
      const wait = spendRetry(state, outage)
      const summary =
        name + " " + (wait ? "将在一分钟后重试" : "交付未完成") + " · " + bound(String(error.message), 450)
      const head = state.check?.head ?? state.pendingHead
      options.progress?.({
        repo,
        number,
        head,
        phase: wait ? "retrying" : "returned",
        at: new Date().toISOString(),
        detail: summary,
      })
      if (!wait && head) {
        const pr = await api.call("pulls/" + number)
        if (!pr.merged && pr.auto_merge && pr.head.sha === head) await api.cancelAuto(number)
        await api.call("statuses/" + head, "POST", {
          state: "failure",
          context: "delivery",
          description: "CyclePilot 交付失败，请查看执行记录",
        })
      }
      return { wait, text: output(name, { summary, wait, head, failed: !wait }, notify, state) }
    } finally {
      writeFileSync(journal + ".tmp", JSON.stringify(state), { mode: 0o600, flush: true })
      renameSync(journal + ".tmp", journal)
    }
  })
}

export async function run(args: string[]) {
  const { positionals, values: v } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      "auto-merge": { type: "boolean" },
      "review-policy": { type: "string" },
      "review-status": { type: "string" },
      toolkit: { type: "string" },
      "progress-command": { type: "string" },
      "notify-command": { type: "string" },
      context: { type: "string" },
      pr: { type: "string" },
      "test-local-health": { type: "boolean" },
      "state-dir": { type: "string" },
    },
  })
  requireValid(positionals.length === 1, "需要一个可信仓库名")
  const repo = repository(positionals[0])
  const input = v.context ?? process.env.CYCLEPILOT_CONTEXT
  const context = input ? JSON.parse(readFileSync(input, "utf8")) : {}
  const number = input ? subjectNumber(repo, context) : Number(v.pr)
  requireValid(number > 0 && Number.isSafeInteger(number), "需要有效的 --pr 或 CyclePilot 任务上下文")
  const home = process.env.CYCLEPILOT_HOME ?? join(homedir(), ".cyclepilot")
  const folder = join(v["state-dir"] ?? join(home, "worker", "delivery"), repo, String(number))
  const options: Options = {
    repo,
    number,
    context,
    folder,
    auto: v["auto-merge"],
    reviewStatus: v["review-status"],
    policy: v["review-policy"],
    toolkit: v.toolkit,
    local: v["test-local-health"],
    deferReturns: Boolean(v["notify-command"]),
    progress: (row) => {
      if (v["progress-command"]) invoke(v["progress-command"], row)
    },
  }
  const deadline = Date.now() + 1800000
  for (;;) {
    const result = await step(options, v["notify-command"])
    if (input || !result.wait || Date.now() >= deadline) return result.text
    console.error(result.text.split("\n")[0])
    await delay(60000)
  }
}
if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  console.log(await run(process.argv.slice(2)))
}
