export class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}
export function check(condition: unknown, message: string, status = 400): asserts condition {
  if (!condition) throw new HttpError(status, message)
}
export function obj(o: any, fields?: string) {
  check(o && typeof o === "object" && !Array.isArray(o), "需要 JSON 对象")
  for (const k of Object.keys(o))
    check(
      !["__proto__", "prototype", "constructor"].includes(k) && (!fields || fields.split(" ").includes(k)),
      "不支持字段 " + k,
    )
}
export function str(s: any, label: string, max = 4096, optional = false) {
  if (optional && s == null) return
  check(
    typeof s === "string" &&
      (optional || s.trim().length > 0) &&
      !/[\uD800-\uDFFF]/u.test(s) &&
      Array.from(s).length <= max &&
      !s.includes("\0"),
    label + " 必须是有效文本，长度上限 " + max,
  )
}
export function identifier(id: any) {
  str(id, "标识", 100)
  check(/^[a-zA-Z0-9][\w.-]*$/.test(id) && !(id in Object.prototype), "无效标识 " + id)
}
export function dateTime(t: any) {
  check(
    typeof t === "string" &&
      /^\d{4}-\d\d-\d\dT.+(?:Z|[+-]\d\d:\d\d)$/i.test(t) &&
      Number.isFinite(Date.parse(t)),
    "需要带时区的 ISO 时间",
  )
  const calendar = t.slice(0, 10)
  const date = new Date(calendar + "T00:00:00Z")
  check(
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(t) &&
      Number.isFinite(date.valueOf()) &&
      date.toISOString().startsWith(calendar),
    "无效日历日期或时刻",
  )
  return new Date(t).toISOString()
}
export function eventInput(e: any) {
  obj(e, "id type subject summary detail link")
  str(e.id, "id", 200)
  str(e.type, "type", 64)
  check(/^[a-z][a-z0-9._-]*$/.test(e.type), "无效事件类型")
  str(e.subject, "subject", 100, true)
  if (e.subject) check(/^[\w#.:/@-]+$/.test(e.subject), "subject 只允许标识符")
  str(e.summary, "summary", 200, true)
  str(e.detail, "detail", 4000, true)
  str(e.link, "link", 500, true)
  if (e.link) check(/^https?:\/\/[!-~]+$/.test(e.link) && URL.canParse(e.link), "无效链接")
  return e
}
export function askInput(a: any) {
  obj(a, "title text options recommend about key")
  str(a.title, "title", 200)
  str(a.text, "text", 4000)
  str(a.key, "key", 100, true)
  str(a.about, "about", 4000, true)
  check(Array.isArray(a.options) && a.options.length >= 2 && a.options.length <= 5, "提问需要 2 到 5 个选项")
  for (const v of a.options) str(v, "选项", 200)
  if (a.recommend != null)
    check(
      Number.isInteger(a.recommend) && a.recommend >= 0 && a.recommend < a.options.length,
      "recommend 越界",
    )
}
export function resultInput(r: any) {
  obj(r, "outcome summary error session usage limitedUntil ask notice resolve later events link")
  check(["done", "nothing", "failed", "cancelled"].includes(r.outcome), "无效 outcome")
  for (const f of ["session", "summary", "error", "link"]) str(r[f], f, 500, true)
  if (r.limitedUntil != null) {
    check(r.outcome === "failed", "仅失败时可报告限额")
    dateTime(r.limitedUntil)
  }
  if (r.usage != null) {
    obj(r.usage, "input output cached cost")
    for (const n of Object.values(r.usage) as number[])
      check(n === null || (Number.isFinite(n) && n >= 0), "无效用量")
  }
  for (const [field, limit] of Object.entries({ ask: 5, notice: 10, resolve: 50, later: 10, events: 100 }))
    if (r[field] !== undefined)
      check(Array.isArray(r[field]) && r[field].length <= limit, "回执数组错误 " + field)
  for (const a of r.ask ?? []) askInput(a)
  for (const n of r.notice ?? []) {
    obj(n, "title text key fyi")
    str(n.title, "title", 200)
    str(n.text, "text", 4000)
    str(n.key, "key", 100, true)
    check(n.fyi == null || typeof n.fyi === "boolean", "fyi 需要布尔值")
  }
  for (const r1 of r.resolve ?? []) {
    obj(r1, "card reason")
    check(Number.isSafeInteger(r1.card) && r1.card > 0, "无效卡片")
    str(r1.reason, "reason", 1000)
  }
  for (const t of r.later ?? []) {
    obj(t, "key at about cancel")
    str(t.key, "key", 100)
    if (t.cancel === true) check(t.at === undefined, "取消复查不能同时指定时刻")
    else {
      check(t.cancel === undefined, "cancel 仅可为 true")
      dateTime(t.at)
      str(t.about, "about", 4000)
    }
  }
  for (const e of r.events ?? []) eventInput(e)
}
