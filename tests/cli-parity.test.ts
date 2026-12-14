import assert from "node:assert/strict"
import test from "node:test"
import { relative } from "node:path"
import { Hub } from "../cli/client.ts"
import { printWhy } from "../cli/views.ts"
import { arg, render, width } from "../cli/status.ts"
import { resolveProgram } from "../cli/local.ts"
import { parse } from "../cli/main.ts"
import { inbox, weekly, snapshot, LoginRequired } from "../examples/recipes/lark.ts"
import { receipt } from "../worker/contract.ts"
import { browserInvocation } from "../examples/recipes/browser-handoff/handoff.ts"
import { reportSite } from "../examples/recipes/website-watch/check.ts"

test("relative program paths remain stable when the working directory changes", () => {
  const path = relative(process.cwd(), process.execPath)
  assert.equal(resolveProgram(path), process.execPath)
  assert.equal(resolveProgram("node"), "node")
  assert.equal(resolveProgram("./missing"), undefined)
  assert.deepEqual(parse(["resolve", "1", "已完成", "--all"]).args, ["1", "已完成 --all"])
  assert.throws(() => parse(["runs", "-j"]))
})
test("status priority, width, quoting and Chinese run state", () => {
  const state = {
    now: new Date().toISOString(),
    cards: [{ id: 3, kind: "ask", title: "选择", options: ["甲", "乙"] }],
    runs: [
      { id: 4, state: "claimed", rule: "检查" },
      { id: 1, state: "done", rule: "日报" },
    ],
    lines: [{ name: "定期任务", nextAt: new Date().toISOString() }],
    agents: [{ name: "离线执行端", online: false }],
    spending: { today: { rounds: 1, tokens: 30, cost: 0.001 }, week: { rounds: 0 } },
  }
  const text = render(state, { columns: 60, color: false })
  assert.match(text, /^等你 1 · 在跑 1/)
  assert.match(text, /已完成/)
  assert.match(text, /\<\$0\.01/)
  assert.ok(text.indexOf("选择") < text.indexOf("进行中"))
  assert.ok(text.split("\n").every((line) => width(line) <= 60))
  assert.equal(width("台a"), 3)
  assert.equal(arg("it's anything", true), "'it''s anything'")
})
test("mail skips ignored senders, fetches only allowed text, and identifies missing records", () => {
  let seen = 0
  const query = (args: string[]) => {
    seen++
    if (args.includes("+messages")) {
      assert.deepEqual(args.slice(3), ["real", "--html=false"])
      return { messages: [{ message_id: "real", body_plain_text: "message" }] }
    }
    return args.includes("--page-token")
      ? { messages: [{ message_id: "real", from: "user@example.org" }], has_more: false }
      : {
          messages: [{ message_id: "ignored", from: "auto@example.org" }],
          has_more: true,
          page_token: "next",
        }
  }
  const result = inbox({ maxMessages: 1, bodyChars: 2, skipSenders: ["auto@example.org"] }, Date.now(), query)
  assert.equal(seen, 3)
  assert.equal(result.messages[0].text, "me")
  assert.equal(result.messages[0].truncated, true)
  assert.equal(result.scanned.complete, true)
  assert.throws(() =>
    inbox({}, Date.now(), (args) =>
      args.includes("+messages") ? { messages: [], unavailable_message_ids: ["id"] } : query(args),
    ),
  )
  const auth = receipt(
    snapshot("inbox", {}, () => {
      throw new LoginRequired()
    }),
  )
  assert.equal(auth.ask.length, 1)
  assert.equal(auth.events, undefined)
  assert.equal(
    receipt(
      snapshot("brief", { answers: [{ choice: 1 }] }, () => {
        throw Error()
      }),
    ).outcome,
    "nothing",
  )
})
test("weekly reports filter recipients and detect pagination drift", () => {
  const rule = {
    reportRule: "weekly",
    reportUsers: ["owner"],
    tables: [{ name: "a", baseToken: "base", tableId: "table", fields: ["status"] }],
  }
  const fixture = {
    items: ["owner", "other"].map((from_user_id) => ({
      from_user_id,
      commit_time: 1000,
      rule_name: "weekly",
    })),
    has_more: false,
  }
  const report = weekly(rule, 1100000, (argv) =>
    argv[0] === "api" ? fixture : { data: [["ok"]], has_more: false },
  )
  assert.equal(report.reports.length, 1)
  assert.equal(report.tables[0].rows[0].status, "ok")
  let version = 0
  assert.throws(
    () =>
      weekly(rule, 1100000, (argv) =>
        argv[0] === "api" ? fixture : { data: [["ok"]], has_more: true, version: version++ },
      ),
    /变化/,
  )
})
test("browser resume is a literal argument and website recovery resolves the matching alert", () => {
  const argv = browserInvocation(
    { url: "https://example.org/", checks: ["页面标题"], command: ["browser"], allowedActions: ["只读"] },
    "resume-id",
  )
  assert.deepEqual(argv.slice(0, 3), ["browser", "--resume", "resume-id"])
  const site = { url: "https://example.org/", contains: "ok" }
  const fault = { ok: false, reason: "503" }
  const notice = receipt(reportSite(site, [], fault)).notice[0]
  const current = [{ title: notice.title, card: 7 }]
  assert.equal(receipt(reportSite(site, current, fault)).outcome, "nothing")
  const ok = receipt(reportSite(site, current, { ok: true, reason: "正常" }))
  assert.equal(ok.resolve[0].card, 7)
  assert.equal(ok.events[0].type, "site.recovered")
})
test("why uses the timeline without dumping hidden rule data", (t) => {
  const lines: string[] = []
  t.mock.method(console, "log", (...args: unknown[]) => lines.push(args.join(" ")))
  printWhy({
    facts: [{ secret: "private" }],
    timeline: [{ at: new Date().toISOString(), kind: "result", text: "收到回执" }],
  })
  assert.match(lines.join(""), /^\d\d-\d\d \d\d:\d\d:\d\d  收到回执$/)
})

test("older state endpoints paginate only completed runs for one rule", async () => {
  const hub = new Hub({ url: "http://localhost" })
  hub.request = async (path) => {
    if (path.startsWith("/v1/runs")) throw Error("404 · missing")
    if (path === "/v1/state")
      return {
        runs: [
          { id: 40, state: "queued", rule: "sample" },
          { id: 39, state: "done", rule: "other" },
        ],
        nextBefore: 39,
      }
    return {
      runs: Array.from({ length: 22 }, (_, i) => ({ id: 38 - i, state: "done", rule: "sample" })),
      nextBefore: null,
    }
  }
  const page = await hub.call("runs", { rule: "sample" })
  assert.equal(page.runs.length, 20)
  assert.equal(page.nextBefore, 19)
})
