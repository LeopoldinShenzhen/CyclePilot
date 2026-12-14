import { test } from "node:test"
import assert from "node:assert/strict"
import { createHmac } from "node:crypto"
import { once } from "node:events"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import github from "../plugins/github/source.ts"
import gitlab from "../plugins/gitlab/source.ts"
import { payload, substitute } from "../plugins/webhook/templates.ts"
import { runChannels } from "../host/channels.ts"
import { handleClick, render } from "../plugins/feishu/channel.ts"
import type { Card, Hub } from "../plugins/channel.ts"
import { eventInput } from "../protocol/validate.ts"

test("GitHub validates bytes before reading a review and bounds Unicode safely", () => {
  const body = JSON.stringify({
    action: "submitted",
    repository: { full_name: "org/sdk" },
    pull_request: { number: 89, title: "original" },
    review: { body: "值".repeat(199) + "🟢" + "x".repeat(4500), html_url: "https://example.invalid/p/89" },
  })
  const secret = "sample"
  const headers = {
    "x-hub-signature-256": "sha256=" + createHmac("sha256", secret).update(body).digest("hex"),
    "x-github-event": "pull_request_review",
    "x-github-delivery": "id",
  }
  const [event] = github({ headers, body, secret })
  eventInput(event)
  assert.equal(event.subject, "org/sdk#89")
  assert.equal(event.id, "id")
  assert.equal(event.type, "pull_request_review.submitted")
  assert.equal(event.summary.length, 199)
  assert.equal(event.detail.length, 4000)
  assert.throws(() => github({ headers, body: body + " ", secret }))
  assert.throws(() => github({ headers, body, secret: "" }))
})

test("GitLab retains the issue identity for notes and a deterministic fallback id", () => {
  const body = JSON.stringify({
    object_kind: "note",
    project: { path_with_namespace: "org/sub/app" },
    issue: { iid: 17 },
    object_attributes: { action: "create", note: "hello" },
  })
  const input = { headers: { "x-gitlab-token": "xyz" }, body, secret: "xyz" }
  const [event] = gitlab(input)
  eventInput(event)
  assert.equal(event.id, gitlab(input)[0].id)
  assert.equal(event.subject, "org/sub/app#17")
  assert.equal(event.detail, "hello")
  assert.throws(() => gitlab({ ...input, secret: "different" }))
})

test("templates suppress mentions, preserve literal placeholders and reject oversized messages", () => {
  assert.deepEqual(substitute({ x: ["{text}"] }, "$&$1"), { x: ["$&$1"] })
  assert.deepEqual(payload("discord", "@everyone").allowed_mentions, { parse: [] })
  assert.equal(payload("slack", "x").mrkdwn, false)
  assert.deepEqual(payload("dingtalk", "hi").text, { content: "hi" })
  assert.throws(() => payload("wecom", "中".repeat(800)))
  const body =
    payload("wecom", "[fake](https://example.invalid)", "https://example.invalid/c/x").markdown?.content ?? ""
  assert.doesNotMatch(body, /\[fake\]/)
  assert.match(body, /点击处理/)
})

const card: Card = {
  id: 9,
  version: 1,
  kind: "ask",
  state: "open",
  title: "备选时间",
  text: "请确认",
  rule: "同步",
  options: ["10:00", "11:00"],
  recommend: 0,
}
test("Feishu callbacks require a card, operator and message, and support text answers", async () => {
  const data: any[] = []
  const hub = {
    answer: async (id: number, answer: any) => {
      data.push([id, answer])
    },
  } as Hub
  const view = render(card)
  assert.equal(view.header.subtitle?.content, "来源：同步")
  const actions = view.body.elements.filter((e) => e.tag === "interactive_container")
  assert.equal(actions.length, 2)
  assert.doesNotMatch(JSON.stringify(render({ ...card, state: "done", choice: 1 })), /callback/)
  await handleClick(hub, JSON.stringify({ action_value: JSON.stringify(actions[1].behaviors[0].value) }))
  const base = { operator_id: "ou_a", message_id: "om_b" }
  await handleClick(
    hub,
    JSON.stringify({ ...base, action_value: JSON.stringify(actions[1].behaviors[0].value) }),
  )
  await handleClick(
    hub,
    JSON.stringify({
      ...base,
      action_name: "ask_text_submit_9",
      form_value: JSON.stringify({ note: "明天\u2028中午" }),
    }),
  )
  assert.deepEqual(data, [
    [9, { by: "ou_a", ref: "om_b", choice: 1 }],
    [9, { by: "ou_a", ref: "om_b", text: "明天\u2028中午" }],
  ])
})

test("channel loop posts to a local webhook, does not leak the hub key, and reports delivery and rejection", async (t) => {
  const abort = new AbortController()
  const reports: any[] = []
  let sends = 0,
    claims = 0
  const server = createServer(async (req, res) => {
    let raw = ""
    for await (const part of req) raw += part
    if (req.url === "/robot") {
      assert.equal(req.headers.authorization, undefined)
      assert.match(JSON.parse(raw).text.content, /备选时间/)
      res.end(JSON.stringify({ errcode: ++sends === 1 ? 0 : 500 }))
    } else {
      assert.equal(req.headers.authorization, "Bearer channel-key")
      if (req.method === "GET") {
        if (++claims >= 3) {
          abort.abort()
          res.end("{}")
          return
        }
        res.end(JSON.stringify({ card: { ...card, id: claims } }))
      } else {
        reports.push([req.url, JSON.parse(raw)])
        res.end("{}")
      }
    }
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    abort.abort()
    server.closeAllConnections()
    server.close()
  })
  const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port
  await runChannels(
    {
      url,
      channels: {
        notices: { use: "webhook", key: "channel-key", platform: "dingtalk", url: url + "/robot" },
      },
    },
    process.cwd(),
    AbortSignal.any([abort.signal, AbortSignal.timeout(9000)]),
  )
  assert.deepEqual(
    reports.map((row) => row[0]),
    ["/v1/cards/1/delivered", "/v1/cards/2/failed"],
  )
})
