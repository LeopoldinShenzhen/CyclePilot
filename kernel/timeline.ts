import type { Ledger, Row } from "./store.ts"

// The API never returns journal deltas. They contain private job configuration.
export function explain(db: Ledger, id: number) {
  const records = db.trace(id)
  const facts: Row[] = []
  const timeline: { seq: number; at: string; kind: string; text: string }[] = []
  const seen = new Set<string>()
  let before: any, pending: any
  function line(f: Row, text: string, kind = f.kind) {
    timeline.push({ at: f.at, seq: f.seq, kind, text })
  }
  const session = () => {
    if (pending) line(pending.fact, ["会话", pending.session, pending.link].filter(Boolean).join(" "))
    pending = undefined
  }
  for (const { fact, edits } of records) {
    const rows = (space: string) =>
      edits.filter(([k, , v]) => k === space && v).map(([, , v]) => JSON.parse(v!))
    const runs = rows("run")
    const r = runs.findLast((x: any) => x.id === id)
    const mine = fact.run === id || (!fact.run && !!r)
    const cards = rows("card").filter((c: any) => c.run === id)
    const receipt = rows("receipt").find((c: any) => c.id === id)
    const rejected = receipt?.answer?.rejected ?? []
    if (fact.run && fact.run !== id)
      facts.push({ seq: fact.seq, kind: fact.kind, at: fact.at, run: id, from: fact.run })
    else facts.push(rejected.length ? { ...fact, rejected } : fact)
    if (r) {
      for (const [i, e] of r.events.entries()) {
        if (e.trigger) continue
        const key = "e" + r.eventIds[i]
        if (seen.has(key)) continue
        seen.add(key)
        line(
          { ...fact, at: e.receivedAt ?? fact.at },
          ["收到", e.source, e.type, e.id, e.subject === e.id ? "" : e.subject, e.summary]
            .filter(Boolean)
            .join(" "),
          "event",
        )
      }
      for (const a of r.answers) {
        if (seen.has("a" + a.card)) continue
        seen.add("a" + a.card)
        line({ ...fact, at: a.at }, a.by + "回答「" + a.title + "」：" + (a.chosen ?? a.text), "answer")
      }
      for (const t of r.timers) {
        const key = JSON.stringify([t.key, t.at])
        if (seen.has(key)) continue
        seen.add(key)
        line(fact, "复查到期 " + t.key + " " + (t.about ?? ""), "due")
      }
      if (r.state === "claimed" && r.revisions.length !== (before?.revisions?.length ?? 0)) {
        session()
        line(
          fact,
          "开始「" +
            r.rule +
            "」 · 规则版本 #" +
            r.revisions.at(-1) +
            " · " +
            r.worker +
            " / " +
            r.agent +
            " · 第 " +
            r.attempt +
            " 次",
          "claim",
        )
      }
      if (r.session && (before?.session !== r.session || before?.link !== r.link))
        pending = { fact, session: r.session, link: r.link }
      if (r.stopping && !before?.stopping) line(fact, "已请求停止")
      if (r.state === "unknown" && before?.state !== "unknown") line(fact, "等待执行端确认结果")
      if (receipt || (r.finishedAt && !before?.finishedAt)) {
        session()
        if (r.finishedAt) line(fact, "结束：" + (r.summary || r.error || r.state), "result")
        else
          line(
            fact,
            "执行失败：" +
              (r.error || "未返回原因") +
              (r.retryAt ? " · 将于 " + r.retryAt + " 重试" : " · 等待可用执行端"),
            "failed",
          )
        for (const e of r.emitted ?? []) line(fact, "发出 " + e.type + " " + e.id, "emit")
        for (const x of rejected) {
          const e = fact.result?.events?.find((v: any) => v.id === x.id)
          const reason =
            (e || x.what) && x.reason === "规则未授权事件"
              ? "规则「" + r.rule + "」没有写可以发 " + (e?.type ?? x.what)
              : x.reason
          line(fact, "未执行：" + reason + " #" + (x.id ?? x.card ?? x.what ?? "操作"), "rejected")
        }
      }
      before = r
    }
    for (const c of cards) {
      if (c.version === 1) {
        if (!c.automatic)
          line(
            fact,
            (c.kind === "ask" ? "提问" : "通知") + " #" + c.id + " 「" + c.title + "」 " + c.text,
            "card",
          )
      } else if (c.state === "answered" || c.state === "decided") {
        line(fact, c.by + "回答「" + c.title + "」：" + c.answer, "answer")
        const next = runs.find((x: any) => x.answers.some((a: any) => a.card === c.id))
        if (next) line(fact, "回答后继续：第 " + next.id + " 轮", "continuation")
      } else if (c.result) line(fact, "卡片 #" + c.id + " 结案：" + c.result, "resolve")
    }
    if (mine && receipt) {
      for (const [space, k, v] of edits) {
        if (space !== "timer") continue
        const t = v ? JSON.parse(v) : null
        line(
          fact,
          t ? "安排复查 " + t.key + " " + t.at + " " + (t.about ?? "") : "取消复查 " + JSON.parse(k)[2],
          "timer",
        )
      }
    }
  }
  session()
  timeline.sort((a, b) => a.at.localeCompare(b.at) || a.seq - b.seq)
  return { run: id, facts, timeline }
}
