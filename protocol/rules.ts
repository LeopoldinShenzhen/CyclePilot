import { check, str, obj, identifier } from "./validate.ts"
import { nextCron } from "../kernel/cron.ts"
import { posix, win32 } from "node:path"
export const systemZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
export function pattern(types: string[], type: string) {
  return types.some((x) => x === "*" || x === type || (x.endsWith("*") && type.startsWith(x.slice(0, -1))))
}
export function matches(rule: any, source: string, type: string): boolean {
  return rule.when?.source === source && pattern(rule.when.types, type)
}
function list(items: any, name: string) {
  check(Array.isArray(items), name + " 应为数组")
  for (const s of items) str(s, name, 300)
}
function cap(n: any) {
  if (n !== undefined) check(Number.isSafeInteger(n) && n > 0, "并行数必须为正整数")
}
export function parseRules(raw: string): any {
  const cfg = JSON.parse(raw.replace(/^\uFEFF/, ""))
  obj(cfg, "agents sources rules channels defaultChannels elsewhere timezone askFirst")
  cfg.timezone ??= systemZone
  str(cfg.timezone, "timezone")
  new Intl.DateTimeFormat("en", { timeZone: cfg.timezone })
  cfg.sources ??= {}
  cfg.channels ??= {}
  cfg.elsewhere ??= []
  cfg.agents ??= {}
  for (const map of [cfg.agents, cfg.sources, cfg.channels]) {
    obj(map)
    for (const [key, entry] of Object.entries(map) as any) {
      identifier(key)
      obj(entry)
      if (entry.name !== undefined) str(entry.name, "name", 200)
    }
  }
  if (cfg.askFirst) list(cfg.askFirst, "askFirst")
  for (const s of Object.values<any>(cfg.sources)) if (s.adapter) identifier(s.adapter)
  for (const c of Object.values<any>(cfg.channels)) {
    if (c.answerers !== undefined) list(c.answerers, "answerers")
    if (c.links !== undefined) check(typeof c.links === "boolean", "links 需要布尔值")
  }
  function channels(names: any) {
    if (names === undefined) return
    list(names, "channels")
    for (const name of names) check(Object.hasOwn(cfg.channels, name), "通道未注册 " + name)
  }
  channels(cfg.defaultChannels)
  for (const [id, a] of Object.entries<any>(cfg.agents)) {
    identifier(a.worker)
    identifier(a.use ?? id)
    cap(a.maxActive)
    if (a.command) list(a.command, "command")
    if (["command", "acp", "delivery"].includes(a.use ?? id)) check(a.command?.length, "需要 command 数组")
    if (a.timeout !== undefined) check(Number.isFinite(a.timeout) && a.timeout > 0, "timeout 必须大于零")
    if (a.access) check(["read", "edit", "full"].includes(a.access), "无效 access")
    if (a.fallback)
      check(a.fallback !== id && Object.hasOwn(cfg.agents, a.fallback), "无效 fallback " + a.fallback)
  }
  check(Array.isArray(cfg.rules) && Array.isArray(cfg.elsewhere), "需要 rules 数组")
  const names = new Set<string>(),
    parallel = new Map<string, number>()
  function route(spec: any) {
    obj(spec, "source types")
    check(Object.hasOwn(cfg.sources, spec.source), "未登记来源 " + spec.source)
    list(spec.types, "types")
    check(spec.types.length && spec.types.every((t: string) => /^[\w.:-]*\*?$/.test(t)), "事件匹配模式无效")
  }
  for (const r of [...cfg.rules, ...cfg.elsewhere]) {
    obj(
      r,
      "name when to cwd skill prompt title tags group parallel resume tell emits channels maxActive source cron model effort",
    )
    str(r.name, "规则名", 200)
    check(!names.has(r.name) && ![".", ".."].includes(r.name), "重复或无效的规则 " + r.name)
    names.add(r.name)
    const external = cfg.elsewhere.includes(r)
    if (!external || r.to || r.cwd) check(Object.hasOwn(cfg.agents, r.to), "找不到 Agent " + r.to)
    if (!external || r.cwd) {
      str(r.cwd, "cwd")
      check(
        posix.isAbsolute(r.cwd) || win32.isAbsolute(r.cwd) || /^~[\\/]/.test(r.cwd),
        "cwd 需要绝对路径或 ~/",
      )
      check(r.prompt || r.skill, "请提供 prompt 或 skill")
    }
    for (const key of ["prompt", "skill", "group", "title"]) if (r[key] !== undefined) str(r[key], key, 64000)
    if (r.title)
      check(
        /^[\p{L}\p{N}]\S*$/u.test(r.title) && !r.title.replace(/\{(?:id|subject)\}/g, "").match(/[{}]/),
        "无效 title",
      )
    if (r.resume !== undefined) check(typeof r.resume === "boolean", "resume 需要布尔值")
    if (r.tell !== undefined) check(["needed", "never", "always"].includes(r.tell), "tell 不受支持")
    if (r.tags) list(r.tags, "tags")
    cap(r.maxActive)
    cap(r.parallel)
    channels(r.channels)
    if (r.emits) route(r.emits)
    if (!external) {
      const g = r.group ?? r.name
      check(!parallel.has(g) || parallel.get(g) === (r.parallel ?? 1), "同组 parallel 必须一致")
      parallel.set(g, r.parallel ?? 1)
      obj(r.when)
      if (r.when.cron) obj(r.when, "cron")
      else route(r.when)
    }
    const cron = external ? r.cron : r.when.cron
    if (cron) {
      str(cron, "cron", 200)
      nextCron(cron, cfg.timezone, "2026-01-01T00:00:00Z")
    }
  }
  return cfg
}
