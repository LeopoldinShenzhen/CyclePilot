import assert from "node:assert/strict"
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { checkPull, deployed, DeploymentFailed, freshCheck } from "../plugins/delivery/checks.ts"
import { GitHubUnavailable, type Api } from "../plugins/delivery/github.ts"
import { handoff, needsAttention, retryData, spendRetry } from "../plugins/delivery/handoff.ts"
import { addLedger, decisions, type Ledger } from "../plugins/delivery/ledger.ts"
import { pending } from "../plugins/delivery/poll.ts"
import { settings } from "../plugins/delivery/project.ts"
import { classifyDiff, reviewCommand, titlePath } from "../plugins/delivery/review.ts"
import { deliver, type Journal } from "../plugins/delivery/delivery.ts"
import feishu, { render } from "../plugins/feishu/channel.ts"
import type { Card, Hub } from "../plugins/channel.ts"

const sha = "1".repeat(40),
  subject = "org/team#4",
  at = Date.parse("2026-01-01T12:00:00Z")
const config = settings({
  repo: "org/team",
  internal: ["docs/**"],
  review: { points: "GUIDE.md", xhigh: ["tests/critical.ts"] },
  check: { workflow: "verify.yml", job: "check", ready_after_review: true },
})
const iso = (time: number) => new Date(time).toISOString()

test("resumed CI work restores the original handoff and retry budgets, not a later request", () => {
  assert.equal(config.ready_after_review, true)
  const state: Journal = {
    started: at,
    check: {
      head: sha,
      since: at,
      began: at,
      restarted: true,
      after: 903,
      rerun: { id: 904, attempt: 2, at },
    },
    failures: 1,
    unavailable: 57,
    syncs: 2,
  }
  const retry = retryData(subject, state, at)
  assert.equal(retry.at, iso(at + 60000))
  const restored = handoff(subject, { timers: [retry] }, {}, at + 61000)
  assert.deepEqual(restored, state)
  assert.equal(spendRetry(restored, true), true)
  assert.equal(spendRetry(restored, false), true)
  assert.equal(spendRetry(restored, true), true)
  assert.equal(spendRetry(restored, true), false)
  assert.equal(restored.failures, 2)
  const event = { receivedAt: iso(at + 80000) }
  const fresh = handoff(subject, { timers: [retry], events: [event] }, restored, at + 90000)
  assert.equal(fresh.started, at + 80000)
  assert.equal(fresh.check, undefined)
  assert.equal(handoff("org/team#5", { timers: [retry] }, {}, at + 61000).check, undefined)
})

test("the latest failed status sets the notice delay and a renewed request cancels escalation", () => {
  const pr = { labels: ["deliver-attended"], state: "open" }
  const status = { state: "failure", created_at: iso(at) }
  assert.equal(needsAttention(pr, status, at + 1799999), false)
  assert.equal(needsAttention(pr, status, at + 1800000), true)
  assert.equal(needsAttention({ ...pr, state: "closed" }, status, at + 1800001), false)
  assert.equal(needsAttention({ ...pr, state: "closed", merged: true }, status, at + 1800001), true)
  assert.equal(needsAttention({ ...pr, labels: [...pr.labels, "deliver"] }, status, at + 1800001), false)
  assert.equal(needsAttention(pr, { ...status, state: "pending" }, at + 1800001), false)
})

test("stale polling events cannot notify the owner after a more recent handoff", async () => {
  const item = {
    number: 4,
    labels: [{ name: "deliver-attended" }],
    pull_request: {},
    state: "open",
    head: { sha },
  }
  const failed = {
    context: "delivery",
    state: "failure",
    created_at: iso(Date.now() - 3600000),
    description: "回归检查失败",
  }
  const api = {
    call: async () => item,
    ready: async () => assert.fail("must not change draft state"),
    merge: async () => assert.fail("must not merge"),
    cancelAuto: async () => assert.fail("must not change automatic merge"),
    pages: async (path: string) => {
      if (path.startsWith("issues?")) return path.includes("deliver-attended") ? [item] : []
      if (path.includes("/events"))
        return [{ id: 123, event: "labeled", label: { name: "deliver-attended" }, created_at: iso(at) }]
      return [failed]
    },
  } as Api
  const rows = await pending(api, true)
  assert.deepEqual(rows, [{ number: 4, head: sha, kind: "unacknowledged", labelEvent: 123 }])
  const options = {
    repo: "org/team",
    number: 4,
    folder: "",
    context: { events: [{ type: "delivery.org.team.unacknowledged" }] },
  }
  assert.match((await deliver(options, {}, { api })).details ?? "", /回归检查失败/)
  failed.created_at = iso(Date.now())
  assert.equal((await deliver(options, {}, { api })).failed, undefined)
  assert.deepEqual(await pending(api, true), [])
})

test("a missing required job restarts once, a queued job never triggers a draft transition", async () => {
  const run = {
    event: "pull_request",
    id: 11,
    head_sha: sha,
    created_at: iso(Date.now() - 1200000),
    status: "in_progress",
  }
  const transitions: boolean[] = []
  const jobs: any[] = []
  const api = {
    call: async (path: string) => (path.includes("/jobs") ? { jobs } : { workflow_runs: [run] }),
    ready: async (_n: number, draft: boolean) => {
      transitions.push(draft)
    },
  } as Api
  const state = freshCheck(sha)
  jobs.push({ name: "check (mac)", status: "queued" })
  assert.equal(await checkPull(api, 4, config, state), "waiting")
  assert.deepEqual(transitions, [])
  jobs[0] = { name: "setup", status: "completed", conclusion: "success" }
  assert.equal(await checkPull(api, 4, config, state), "waiting")
  assert.deepEqual(transitions, [true, false])
  assert.equal(state.after, 11)
  state.since = Date.now() - 610000
  await assert.rejects(checkPull(api, 4, config, state), /再次|重新触发/)
  assert.equal(transitions.length, 2)
})

test("a transient refusal preserves the one rerun while failures during the handoff are final", async () => {
  const run = {
    event: "pull_request",
    id: 21,
    head_sha: sha,
    run_attempt: 2,
    updated_at: iso(at - 1000),
    status: "completed",
    conclusion: "failure",
  }
  const state = freshCheck(sha, at)
  let retries = 0
  const api = {
    call: async (path: string, method: string) => {
      if (method === "POST") {
        if (++retries === 1) throw new GitHubUnavailable("temporary")
        return {}
      }
      return path.includes("/jobs") ? { jobs: [] } : { workflow_runs: [run] }
    },
  } as Api
  await assert.rejects(checkPull(api, 4, config, state), GitHubUnavailable)
  assert.equal(state.rerun, undefined)
  assert.equal(await checkPull(api, 4, config, state), "waiting")
  assert.equal(await checkPull(api, 4, config, state), "waiting")
  run.run_attempt = 3
  await assert.rejects(checkPull(api, 4, config, state), /完整检查/)
  run.updated_at = iso(at + 1000)
  await assert.rejects(checkPull(api, 4, config, freshCheck(sha, at)), /完整检查/)
  assert.equal(retries, 2)
})

test("a replacement deployment must be a successful descendant and cannot mask a failed workflow", async () => {
  const target = "2".repeat(40)
  const first = {
    head_sha: sha,
    event: "push",
    head_branch: "main",
    status: "completed",
    conclusion: "cancelled",
  }
  const successor = { ...first, head_sha: target, conclusion: "success" }
  const api = {
    call: async (path: string) => ({ workflow_runs: path.includes("head_sha") ? [first] : [successor] }),
  } as Api
  assert.equal(await deployed(api, "ship.yml", sha, () => false), "waiting")
  assert.deepEqual(await deployed(api, "ship.yml", sha, (id) => id === target), { target })
  first.conclusion = "failure"
  await assert.rejects(
    deployed(api, "ship.yml", sha, () => true),
    DeploymentFailed,
  )
  first.conclusion = "success"
  assert.equal(await deployed(api, "ship.yml", sha), "passed")
})

test("review groups preserve guarded tests, code and executable docs for detailed inspection", () => {
  const files = [
    "tests/guard-x.ts",
    "tests/fast.ts",
    "tests/critical.ts",
    "docs/help.md",
    "docs/executable.md",
    "src/app.ts",
  ]
  const entries = files.map((file) => ({
    file,
    from: "100644",
    to: file === "docs/executable.md" ? "100755" : "100644",
    status: "M",
  }))
  const chunks = files.map((file) => "diff --git a/" + file + " b/" + file + "\n@@ -0 +1 @@\n+added\n")
  const { diff } = classifyDiff(entries, chunks.join(""), config)
  const main = diff.split("# 测试")[0]
  for (const path of [files[0], files[2], files[4], files[5]]) assert.ok(main.includes(path))
  assert.ok(!main.includes(files[1]) && !main.includes(files[3]))
  assert.ok(diff.indexOf(files[1]) > diff.indexOf("# 测试"))
  assert.ok(diff.indexOf(files[3]) > diff.indexOf("# 说明文字"))
  assert.ok(classifyDiff([entries[3]], chunks[3].replace("+added", "-gone"), config).docsRemoved)
  assert.ok(!classifyDiff([entries[3]], chunks[3], config).docsRemoved)
  assert.equal(titlePath('"docs/our notes.md":1 文字问题'), "docs/our notes.md")
  assert.equal(titlePath("src/example.ts:120 后果"), "src/example.ts")
  assert.ok(reviewCommand({}, "file").args.includes("--ephemeral"))
  assert.ok(!reviewCommand({}, "file", "session-id").args.includes("--ephemeral"))
})

test("later review rounds preserve previous decisions but require a new independent answer", () => {
  const ledger: Ledger = {
    base: sha,
    head: sha,
    round: 1,
    policy: "v",
    sessions: [],
    findings: [{ title: "src/app.ts:2", level: "中", text: "结果", how: "触发" }],
  }
  const body = addLedger("说明", ledger).replace("处理：", "处理：已修复")
  const next = { ...ledger, round: 2, head: "3".repeat(40) }
  const appended = addLedger(body, next)
  assert.ok(appended.includes("处理：已修复"))
  assert.equal(decisions(appended, next), "pending")
  assert.equal(
    decisions(appended.replace(/处理：\s*<!--/, "处理：不改，符合当前约定\n\n<!--"), next),
    "declined",
  )
})

test("Feishu CLI mock covers first sends, failed updates, fallback, bot scope handling and shutdown", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "cyclepilot-feishu-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const script = join(root, "lark.mjs"),
    trace = join(root, "calls.jsonl")
  writeFileSync(
    script,
    [
      'import {appendFileSync} from "node:fs"',
      "const args=process.argv.slice(2)",
      "appendFileSync(" + JSON.stringify(trace) + ',JSON.stringify(args)+"\\n")',
      'if (args.includes("consume")){console.error("another event bus is already connected");process.exit(1)}',
      'if (args.includes("patch")){process.stdin.resume();process.exit(1)}',
      'if (args.includes("status")){console.log(JSON.stringify({identities:{user:{openId:"ou_test"}}}));process.exit()}',
      'if (args.some(arg=>arg.includes("permission-needed"))){console.error(JSON.stringify({error:{type:"authorization",subtype:"missing_scope",message:"im:message",console_url:"https://open.feishu.cn/app/cli_abc/auth"}}));process.exit(1)}',
      'console.log(JSON.stringify({ok:true,data:{message_id:"om_new"}}))',
    ].join("\n"),
  )
  const ctrl = new AbortController()
  const base: Card = {
    kind: "ask",
    id: 5,
    version: 3,
    title: "选择",
    text: "请确认",
    options: ["是", "否"],
    state: "open",
  }
  const queue: Card[] = [
    base,
    { ...base, id: 6, ref: "om_old" },
    { ...base, id: 7, state: "done", ref: "om_old" },
    { ...base, id: 8, title: "permission-needed" },
  ]
  const sent: any[] = [],
    failed: any[] = [],
    log: string[] = []
  const hub = {
    async nextCard() {
      const card = queue.shift()
      if (!card) {
        await delay(50)
        ctrl.abort()
      }
      return { card: card ?? null }
    },
    async delivered(...response: any[]) {
      sent.push(response)
    },
    async failed(...response: any[]) {
      failed.push(response)
    },
    async answer() {
      throw Error("not expected")
    },
  } as Hub
  await feishu({ options: { lark: script }, signal: ctrl.signal, hub, log: (message) => log.push(message) })
  assert.deepEqual(sent, [
    [5, 3, "om_new"],
    [7, 3, "om_old"],
  ])
  assert.deepEqual(
    failed.map((item) => item[0]),
    [6, 8],
  )
  assert.match(failed[1][2], /授权.*开发者后台.*open.feishu.cn.*im:message/)
  assert.match(log.join("\n"), /1 分钟后再试/)
  const calls = readFileSync(trace, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
  assert.equal(calls.filter((a) => a.includes("consume")).length, 1)
  const keys = calls
    .filter((a) => a.includes("--idempotency-key"))
    .map((a) => a[a.indexOf("--idempotency-key") + 1])
  assert.deepEqual(keys, ["cyclepilot-card-5", "cyclepilot-card-7-v3", "cyclepilot-card-8"])
  assert.doesNotMatch(JSON.stringify(render({ ...base, kind: "notice", fyi: true })), /form_action_type/)
})
