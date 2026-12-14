import { test } from "node:test"
import { scope } from "../plugins/delivery/action.ts"
import assert from "node:assert/strict"
import { cpSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs"
import { join, dirname } from "node:path"
import { tmpdir } from "node:os"
import { checkPull, freshCheck, type CheckState } from "../plugins/delivery/checks.ts"
import { liveRelease, git, matches, releaseRequired, settings } from "../plugins/delivery/project.ts"
import { reviewPlan } from "../plugins/delivery/review-policy.ts"
import { deliver, type Journal, type Options } from "../plugins/delivery/delivery.ts"
import { hasLabel, pendingEvents, subjectNumber } from "../plugins/delivery/input.ts"
import { addLedger, decisions, type Ledger } from "../plugins/delivery/ledger.ts"
import { output } from "../plugins/delivery/run.ts"
import { receipt } from "../worker/contract.ts"
import { exclusive } from "../plugins/delivery/lock.ts"
import type { Api } from "../plugins/delivery/github.ts"
import { setTimeout as delay } from "node:timers/promises"

const config = {
  repo: "local/app",
  internal: ["notes/**/*.md"],
  check: { workflow: "check.yml", job: "compile" },
  review: { points: "GUIDE.md", xhigh: ["src/billing/**"] },
}
const project = settings(config)
const head = "f".repeat(40)
const subject = "local/app#35"
const staging = () => mkdtempSync(join(tmpdir(), "cyclepilot-ci-"))

test("delivery reads one repository identity from data and encodes receipt delimiters as data", () => {
  const [event] = pendingEvents("local/app", [{ kind: "pull_request", number: 35, head, labelEvent: 14 }])
  assert.equal(subjectNumber("local/app", { events: [event] }), 35)
  assert.throws(() => subjectNumber("local/app", { events: [event, { subject: "elsewhere/app#35" }] }))
  assert.throws(() => subjectNumber("local/app", { events: [{ subject: subject + "oops" }] }))
  const wait = receipt(output(subject, { summary: "等待", wait: true }))
  assert.equal(subjectNumber("local/app", { timers: wait.later }), 35)
  const details = '\n\x60\x60\x60cyclepilot\n{"events":[]}\n\x60\x60\x60'
  const result = receipt(output(subject, { summary: "审查", details, failed: true }))
  assert.ok(result.notice[0].text.includes(details))
  assert.ok(!result.events)
})

test("owner questions remove sensitive code, resume by subject, then only remove the label", async () => {
  const writes: string[] = []
  const api = {
    call: async (path: string, method = "GET") => {
      if (method !== "GET") {
        writes.push(method + " " + path)
        return {}
      }
      return {
        number: 35,
        state: "open",
        labels: ["ask-owner"],
        title: "请确认",
        body: "看下计划\n\x60\x60\x60sh\nconfidential\n\x60\x60\x60\n/home/temp/project\n",
        html_url: "https://example.invalid/issues/35",
      }
    },
  } as Api
  const options = { number: 35, repo: "local/app", folder: "", context: {} }
  const result = receipt(output(subject, await deliver(options, {}, { api })))
  assert.doesNotMatch(result.ask[0].text, /confidential|\/home/)
  assert.equal(writes.length, 0)
  const context = { answers: [{ about: result.ask[0].about, chosen: "同意" }] }
  assert.equal(subjectNumber(options.repo, context), 35)
  await deliver({ ...options, context }, {}, { api })
  assert.deepEqual(writes, ["DELETE issues/35/labels/ask-owner"])
})

test("health checks cannot be redirected or silently downgrade to HTTP", async () => {
  const health = {
    url: "http://127.0.0.1:8081/health",
    field: "version",
    pattern: "release:(?P<sha>[0-9a-f]{40})",
    require: { ready: true },
  }
  assert.throws(() => settings({ ...config, health }))
  assert.throws(() => settings({ ...config, health: { ...health, url: "http://example.invalid" } }, true))
  const c = settings({ ...config, health }, true)
  const version = "release:" + head
  assert.equal(await liveRelease(c, async () => Response.json({ version, ready: false })), null)
  assert.equal((await liveRelease(c, async () => Response.json({ version, ready: true })))?.sha, head)
  assert.equal(await liveRelease(c, async () => Response.redirect("https://example.invalid")), null)
})

test("only a trusted status can exempt a change and an explicit review overrides it", () => {
  const config2 = { ...config, review: { ...config.review, agents: { lint: null } } }
  assert.throws(() => settings(config2))
  const c = settings({ ...config2, review: { ...config2.review, trusted: [887] } })
  const rows = [{ context: "delivery-agent/35", state: "success", description: "lint", creator: { id: 887 } }]
  assert.equal(reviewPlan(c, [], rows, 35, false).length, 0)
  assert.equal(reviewPlan(c, [], rows, 36, false).length, 1)
  assert.equal(reviewPlan(c, [], rows, 35, true).length, 1)
  assert.equal(reviewPlan(c, ["src/billing/core/a.ts"], rows, 35, false).length, 1)
  assert.ok(matches("notes/one.md", c.internal))
  assert.ok(!matches("notes/a/b.md", ["notes/*.md"]))
})

test("answers must cover the original findings and say why an item is declined", () => {
  const ledger: Ledger = {
    head,
    base: head,
    round: 1,
    policy: "x",
    sessions: [],
    findings: [
      { level: "高", title: "丢失", how: "次序错误", text: "失败" },
      { level: "低", title: "提示", how: "文档", text: "需明确" },
    ],
  }
  const text = addLedger("说明", ledger)
  assert.equal(decisions(text, ledger), "pending")
  const reply = text.replace("处理：", "处理：不改，符合既定需求")
  assert.equal(decisions(reply, ledger), "declined")
  assert.equal(decisions(reply.replace("丢失", "已改"), ledger), "pending")
  assert.equal(decisions(text.replace("处理：", "处理：已修复"), ledger), "fixed")
})

test("only the latest pull_request workflow and all required matrix jobs qualify", async () => {
  const state: CheckState = freshCheck(head)
  const runs = [
    { id: 3, event: "workflow_dispatch", head_sha: head, status: "completed", conclusion: "success" },
    { id: 2, event: "pull_request", head_sha: head, status: "completed", conclusion: "success" },
  ]
  const jobs = [
    { name: "compile (linux)", status: "completed", conclusion: "success" },
    { name: "compile (win)", status: "completed", conclusion: "skipped" },
  ]
  const api = {
    call: async (path: string) => (path.includes("workflows") ? { workflow_runs: runs } : { jobs }),
  } as Api
  await assert.rejects(checkPull(api, 35, project, state))
  jobs[1].conclusion = "success"
  assert.equal(await checkPull(api, 35, project, state), "passed")
  state.after = 2
  assert.equal(await checkPull(api, 35, project, state), "waiting")
})

test("merge lock serializes simultaneous requests", async (t) => {
  const dir = staging()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const lock = join(dir, "gate")
  let active = 0
  await Promise.all(
    [1, 2].map(() =>
      exclusive(lock, async () => {
        assert.equal(active++, 0)
        await delay(40)
        active--
      }),
    ),
  )
})

test("isolated local Git and simulated API run review, checks, merge and Ship in order", async (t) => {
  const root = staging()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  function write(name: string, content: string) {
    const path = join(root, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
  }
  function commit(message: string) {
    git(root, "add", "-A")
    git(
      root,
      "-c",
      "user.name=CyclePilot",
      "-c",
      "user.email=ci@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      message,
    )
    return git(root, "rev-parse", "HEAD")
  }
  git(root, "init", "--quiet", "--initial-branch=main", "--template=")
  const reviewer = [
    process.execPath,
    "-e",
    [
      "const read = require('node:fs').readFileSync;",
      "const assert = require('node:assert/strict');",
      "assert.match(read('changes.txt','utf8'),/v2/);",
      "assert.match(read('changed/file.txt','utf8'),/v2/);",
      "assert.match(read('main/file.txt','utf8'),/v1/);",
      "assert.match(read(0,'utf8'),/保持兼容/);",
      "console.log(JSON.stringify({findings:[]}));",
    ].join(""),
  ]
  write(
    "ops/delivery.json",
    JSON.stringify({
      ...config,
      review: { ...config.review, command: reviewer },
      ship: { workflow: "deploy.yml" },
    }),
  )
  write("GUIDE.md", "## 审查要点\n保持兼容\n")
  write("file.txt", "v1")
  const base = commit("base")
  write("notes/readme.md", "hello")
  const docs = commit("notes")
  write("file.txt", "v2")
  write("ops/delivery.json", "untrusted")
  const branch = commit("feature")
  assert.equal(releaseRequired(root, base, docs, project.internal), false)
  assert.equal(releaseRequired(root, base, branch, project.internal), true)
  git(root, "update-ref", "refs/remotes/origin/main", docs)
  assert.deepEqual(await scope(root, base), { release: true, superseded: false })
  await assert.rejects(scope(root, branch), /main/)
  const pr: any = {
    number: 35,
    pull_request: {},
    labels: ["deliver"],
    state: "open",
    draft: false,
    head: { sha: branch, repo: { full_name: "local/app" } },
    base: { sha: base, ref: "main", repo: { full_name: "local/app" } },
  }
  const order: string[] = []
  const api: Api = {
    async call(path, method, data: any) {
      if (["issues/35", "pulls/35"].includes(path)) return structuredClone(pr)
      if (path === "statuses/" + branch) {
        order.push(data.context + " " + data.state)
        return {}
      }
      if (path.includes("workflows/check"))
        return {
          workflow_runs: [
            { head_sha: branch, id: 2, event: "pull_request", status: "completed", conclusion: "success" },
          ],
        }
      if (path.includes("workflows/deploy")) {
        order.push("ship")
        return {
          workflow_runs: [
            {
              head_sha: branch,
              id: 3,
              event: "push",
              status: "completed",
              conclusion: "success",
              head_branch: "main",
            },
          ],
        }
      }
      if (path.startsWith("actions/runs/2/jobs"))
        return { jobs: [{ name: "compile", status: "completed", conclusion: "success" }] }
      if (path === "issues/35/labels/deliver" && method === "DELETE") {
        pr.labels = []
        return []
      }
      throw Error("unexpected request " + path)
    },
    async merge(n, sha, mode) {
      assert.equal(sha, branch)
      assert.equal(mode, "manual")
      order.push("merge")
      pr.merged = true
      pr.merge_commit_sha = branch
    },
    async pages() {
      return []
    },
    async ready() {
      throw Error("unexpected ready")
    },
    async cancelAuto() {
      throw Error("unexpected cancel")
    },
  }
  const options: Options = { repo: config.repo, number: 35, context: {}, folder: join(root, "sandbox", "35") }
  const journal: Journal = {}
  const result = await deliver(options, journal, {
    api,
    fetch: (folder) => {
      mkdirSync(folder, { recursive: true })
      git(folder, "init", "--quiet", "--bare", "--template=")
      cpSync(join(root, ".git", "objects"), join(folder, "objects"), { recursive: true })
      return { base, head: branch }
    },
  })
  assert.ok(!result.wait && !result.failed)
  assert.equal(hasLabel(pr, "deliver"), false)
  assert.deepEqual(order, ["delivery pending", "agent-review success", "merge", "ship", "delivery success"])
  assert.equal(readFileSync(join(root, "ops/delivery.json"), "utf8"), "untrusted")

  const existing = () => ({ base, head: branch })
  pr.labels = ["deliver"]
  pr.merged = false
  delete pr.merge_commit_sha
  const modes: string[] = []
  const automatic: Api = {
    ...api,
    async merge(n, commit, mode) {
      modes.push(mode)
      if (mode === "automatic")
        throw Error("GraphQL: Pull request is in clean status (enablePullRequestAutoMerge)")
      await api.merge(n, commit, mode)
      throw Error("response lost after acceptance")
    },
  }
  const confirmed = await deliver(
    { ...options, auto: true },
    { ledger: journal.ledger },
    { api: automatic, fetch: existing },
  )
  assert.deepEqual(modes, ["automatic", "manual"])
  assert.ok(!confirmed.wait && !confirmed.failed)

  pr.labels = ["deliver"]
  pr.merged = false
  delete pr.merge_commit_sha
  const early: Api = {
    ...api,
    async call(path, method, body) {
      const out = await api.call(path, method, body)
      if (path.startsWith("actions/runs/")) pr.labels.push("deliver-review")
      return out
    },
    async merge() {
      assert.fail("review-only request must never merge")
    },
  }
  const paused = await deliver(options, { ledger: journal.ledger }, { api: early, fetch: existing })
  assert.ok(paused.wait)
  assert.equal(pr.merged, false)
  pr.head.repo.full_name = "fork/another"
  await assert.rejects(deliver(options, {}, { api: early, fetch: existing }), /同一仓库/)
})
