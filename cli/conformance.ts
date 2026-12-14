import { randomUUID } from "node:crypto"
import assert from "node:assert/strict"
import { Hub, type Payload } from "./client.ts"

// Only run against a dedicated test hub with a test rule, worker and channel.
export async function conformance(url: string, fixture: Payload) {
  const { keys, eventType, answerer } = fixture
  for (const role of ["source", "worker", "channel", "owner"])
    if (!keys?.[role]) throw new Error("缺少测试密钥 " + role)
  if (!eventType || !answerer) throw new Error("请提供 eventType 和 answerer")
  const hub = new Hub({ url, owner: keys.owner, source: { name: "test", key: keys.source } })
  const id = randomUUID()
  const test = { id, type: eventType, subject: "test-" + id }
  assert.equal((await hub.request("/healthz", undefined, null)).ok, true)
  await assert.rejects(hub.request("/v1/state", undefined, keys.source), /401|403/)
  const first = await hub.call("emit", test)
  assert.ok(first.routed?.length, "测试事件没有匹配规则")
  const second = await hub.call("emit", test)
  assert.equal(second.event, first.event)
  assert.equal(second.duplicate, true)
  const event = await hub.request("/v1/events/" + first.event, undefined, keys.source)
  const claim = "/v1/work?wait=0&capacity=2&claim=" + id
  const job = (await hub.request(claim, undefined, keys.worker)).job
  assert.ok(
    job?.token && event.runs.some((r: Payload) => r.run === job.run),
    "测试任务未被领取，请检查是否有其他工作节点",
  )
  assert.equal((await hub.request(claim, undefined, keys.worker)).job?.run, job.run)
  const runs = "/v1/runs/" + job.run
  await hub.request(runs + "/started", { session: id }, job.token)
  const receipt = {
    outcome: "done",
    summary: "CyclePilot conformance",
    ask: [{ key: id, title: id, text: "选择测试结果", options: ["通过", "取消"] }],
  }
  const result = await hub.request(runs + "/result", receipt, job.token)
  assert.deepEqual(await hub.request(runs + "/result", receipt, job.token), { ...result, duplicate: true })
  const next = () => hub.request("/v1/cards/next?wait=0", undefined, keys.channel)
  let card = (await next()).card
  for (let n = 0; card && card.title !== id && n < 10; n++) {
    if (card.state === "open") throw new Error("测试通道存在其他待处理卡片")
    await hub.request(
      "/v1/cards/" + card.id + "/delivered",
      { version: card.version, ref: card.ref ?? String(card.id) },
      keys.channel,
    )
    card = (await next()).card
  }
  assert.equal(card?.title, id)
  const path = "/v1/cards/" + card.id
  await hub.request(path + "/delivered", { version: card.version, ref: id }, keys.channel)
  await hub.request(path + "/answer", { choice: 0, by: answerer, ref: id }, keys.channel)
  const follow = (await hub.request("/v1/work?wait=0&claim=" + randomUUID(), undefined, keys.worker)).job
  assert.ok(follow?.run && follow.run !== job.run, "未生成回答后的续办轮次")
  await hub.request(
    "/v1/runs/" + follow.run + "/result",
    { outcome: "done", summary: "测试完成" },
    follow.token,
  )
  const facts = await hub.call("why", { run: job.run })
  assert.ok(facts.facts?.length > 0)
  console.log("协议检查通过 · 鉴权、事件去重、领取、回执重放、卡片投递与回答、续办、历史查询")
}
