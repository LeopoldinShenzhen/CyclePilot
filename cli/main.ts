import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { spawnSync } from "node:child_process"
import { nextCron } from "../kernel/cron.ts"
import { matches, parseRules } from "../protocol/rules.ts"
import { installService, removeService, serviceActive } from "../host/service.ts"
import { Hub, type Payload } from "./client.ts"
import {
  setup,
  config,
  readJson,
  secret,
  version,
  RULES,
  HOME,
  PROGRAM,
  ROOT,
  isRunning,
  type Flags,
} from "./local.ts"
import { json, printRuns, printStatus, printWhy, tryDemo, wakeups } from "./views.ts"
import { arg } from "./status.ts"
import { mcp } from "./mcp.ts"
import { conformance } from "./conformance.ts"

const syntax: Record<string, [string, string, number, number]> = {
  init: [
    "[--agent demo|codex|claude] [--command '程序 {prompt}'] [--port 3350] [--no-service]",
    "配置本机服务和工作节点",
    0,
    0,
  ],
  join: ["<地址> --worker 名称 --key 密钥 [--no-service]", "连接远程中台", 1, 1],
  up: ["", "前台启动中台或工作节点", 0, 0],
  service: ["install|remove|status", "登录服务管理", 1, 1],
  try: ["", "运行完整的问答试验", 0, 0],
  doctor: ["", "检查中台、执行端与通道", 0, 0],
  check: ["[文件]", "离线校验规则文件", 0, 1],
  rules: ["explain [文件]", "解释规则及下次定时时间", 1, 2],
  emit: [
    "<类型> [--id 编号] [--subject 对象] [--summary 摘要] [--detail 详情] [--link 链接] [--key 密钥] [--dry-run]",
    "发送事件或仅预演",
    1,
    1,
  ],
  tell: ["<编号> [--task 任务]", "从标准输入读取一条通知", 1, 1],
  ask: ["--task 任务", "从标准输入读取 JSON 问题", 0, 0],
  status: ["[--json]", "显示当前状态、卡片和最近轮次", 0, 0],
  runs: ["[规则] [--before 编号] [--json]", "查阅完成的轮次", 0, 1],
  wakeups: ["[规则] [--limit 数量] [--json]", "按触发原因统计用量", 0, 1],
  why: ["<轮次> [--json]", "查看事件时间线", 1, 1],
  answer: ["<卡片> [选项序号] [--text 文字]", "回答卡片，序号从 1 开始", 1, 2],
  resolve: ["<卡片> <结果>", "将卡片结案", 2, 2],
  stop: ["<轮次>", "终止本轮工作", 1, 1],
  run: ["<规则> [--subject 对象] [--reason 原因]", "立即触发一轮", 1, 1],
  pause: ["<规则> [--reason 原因] [--until 时间]", "暂停接收事件", 1, 1],
  resume: ["<规则>", "恢复规则并查看跳过的事件", 1, 1],
  replay: ["<规则> --since 时间", "补跑暂停时跳过的事件", 1, 1],
  key: ["new|list|remove [source|owner|worker|channel] [名称]", "管理授权密钥", 1, 3],
  add: ["<Git 地址>", "安装可信插件", 1, 1],
  mcp: ["", "通过标准输入输出提供 MCP 服务", 0, 0],
  conformance: ["<测试地址> --config 文件", "在专用测试实例上运行协议检查", 1, 1],
  backup: ["[目录]", "备份数据库、规则与密钥", 0, 1],
  restore: ["<目录> [--yes]", "停止中台后恢复备份", 1, 1],
  update: ["", "从安装来源更新程序", 0, 0],
  uninstall: ["[--yes]", "移除程序，保留用户数据", 0, 0],
  help: ["[命令]", "查看帮助", 0, 1],
  "--version": ["", "查看版本", 0, 0],
}
const usage = (name: string) => "cyclepilot " + name + " " + syntax[name][0] + "  " + syntax[name][1]
const ensure = (v: unknown, message: string) => {
  if (!v) throw new Error(message)
}
export function parse(argv: string[]) {
  const [name = "help", ...rest] = argv
  if (name === "resolve" && rest.length >= 2 && !rest[0].startsWith("-"))
    return { name, args: [rest[0], rest.slice(1).join(" ")], f: {} as Flags }
  if (
    name === "--help" ||
    name === "-h" ||
    name === "help" ||
    rest.includes("--help") ||
    rest.includes("-h")
  ) {
    const one = ["--help", "-h", "help"].includes(name) ? rest[0] : name
    if (one && !Object.hasOwn(syntax, one)) throw new Error("未知命令 " + one)
    return { name: "help", args: one ? [one] : [], f: {} as Flags }
  }
  if (!Object.hasOwn(syntax, name)) throw new Error("未知命令 " + name + "，运行 cyclepilot help 查看用法")
  const [spec, , min, max] = syntax[name]
  const allowed: string[] = spec.match(/--[a-z-]+/g) ?? []
  const args: string[] = []
  const f: Flags = Object.create(null)
  let options = true
  for (let i = 0; i < rest.length; i++) {
    const value = rest[i]
    if (options && value === "--") {
      options = false
      continue
    }
    if (options && /^-[^-]/.test(value)) throw Error("不支持的选项 " + value + "\n" + usage(name))
    if (!options || !value.startsWith("--")) {
      args.push(value)
      continue
    }
    const [flag, ...inline] = value.split("=")
    const k = flag.slice(2)
    ensure(allowed.includes(flag) && !(k in f), "无效或重复的选项 " + flag + "\n" + usage(name))
    if (["no-service", "dry-run", "json", "yes"].includes(k)) {
      ensure(!inline.length, usage(name))
      f[k] = "1"
    } else {
      const v = inline.length ? inline.join("=") : rest[++i]
      ensure(v && (inline.length || !v.startsWith("--")), flag + " 缺少参数\n" + usage(name))
      f[k] = v
    }
  }
  ensure(args.length >= min && args.length <= max, usage(name))
  return { name, args, f }
}
function positive(raw: string) {
  const n = Number(raw)
  ensure(/^\d+$/.test(raw) && Number.isSafeInteger(n) && n > 0, "需要正整数编号或数量")
  return n
}
function loadRules(file?: string) {
  return parseRules(readFileSync(file ? resolve(file) : RULES, "utf8"))
}
function explain(file?: string) {
  const cfg = loadRules(file)
  console.log("时区 " + cfg.timezone)
  for (const r of cfg.rules) {
    const trigger = r.when.cron
      ? r.when.cron + " · 下次 " + nextCron(r.when.cron, cfg.timezone, new Date().toISOString())
      : r.when.source + " " + r.when.types.join(", ")
    const a = cfg.agents[r.to]
    console.log(r.name + "   " + trigger + " → " + r.to + " @ " + a.worker + "  " + r.cwd)
    console.log(
      "  通道 " +
        ((r.channels ?? cfg.defaultChannels ?? Object.keys(cfg.channels)).join(", ") || "无") +
        "  分组 " +
        (r.group ?? r.name) +
        "  并发 " +
        (r.parallel ?? 1),
    )
  }
  for (const t of cfg.elsewhere) console.log("外部任务 " + t.name + " " + (t.cron ?? ""))
}
async function manageKey(args: string[]) {
  const [action, role, name] = args
  if (action === "list") ensure(args.length === 1, usage("key"))
  else
    ensure(
      ["new", "remove"].includes(action) &&
        ["owner", "worker", "source", "channel"].includes(role) &&
        name &&
        name !== "." &&
        name !== "..",
      usage("key"),
    )
  const cfg = config()
  ensure(cfg.owner, "需要本人密钥")
  const hub = new Hub(cfg)
  if (action === "list") return json(await hub.request("/v1/keys"))
  if (action === "remove")
    return json(
      await hub.request("/v1/keys/" + role + "/" + encodeURIComponent(name), undefined, cfg.owner, "DELETE"),
    )
  if (cfg.hub && !isRunning()) {
    const key = secret()
    const { register } = await import("../host/runtime.ts")
    register(HOME, role, name, key)
    return json({ role, name, key })
  }
  return json(await hub.request("/v1/keys", { role, name }))
}

export async function main(argv: string[]) {
  const { name, args, f } = parse(argv)
  const [a, b] = args
  if (["why", "stop", "answer", "resolve"].includes(name)) positive(a)
  if (f.before) positive(f.before)
  if (f.limit) positive(f.limit)
  switch (name) {
    case "help":
      return console.log(
        a
          ? usage(a)
          : [
              "CyclePilot " + version + "  ·  本地任务调度与问答",
              "",
              ...Object.keys(syntax).map(usage),
              "",
              "数据目录 " + HOME,
              "规则文件 " + RULES,
            ].join("\n"),
      )
    case "--version": {
      const commit = spawnSync("git", ["-C", ROOT, "rev-parse", "--short", "HEAD"], {
        encoding: "utf8",
        windowsHide: true,
      })
      return console.log("CyclePilot " + version + (commit.status === 0 ? "  " + commit.stdout.trim() : ""))
    }
    case "init":
    case "join":
      return setup(f, a)
    case "up": {
      const controller = new AbortController()
      const stop = () => controller.abort()
      process.once("SIGINT", stop)
      process.once("SIGTERM", stop)
      try {
        const { up } = await import("../host/runtime.ts")
        await up(HOME, config(), controller.signal)
      } finally {
        process.off("SIGINT", stop)
        process.off("SIGTERM", stop)
      }
      return
    }
    case "service":
      if (a === "install") {
        config()
        installService(HOME, PROGRAM)
      } else if (a === "remove") removeService(HOME)
      else ensure(a === "status", usage(name))
      return console.log(serviceActive(HOME) ? "CyclePilot 服务已启动" : "CyclePilot 服务未运行")
    case "check":
      return console.log("规则检查通过 · " + loadRules(a).rules.length + " 条规则")
    case "rules":
      ensure(a === "explain", usage(name))
      return explain(b)
    case "key":
      return manageKey(args)
    case "backup":
      return (await import("./backup.ts")).saveBackup(a)
    case "restore":
      return (await import("./backup.ts")).restoreBackup(a, !!f.yes)
    case "uninstall":
      return (await import("./install.ts")).uninstall(!!f.yes)
    case "update":
      return (await import("./install.ts")).update()
    case "add":
      return (await import("./install.ts")).addPlugin(a)
    case "conformance": {
      const file = f.config ?? process.env.CYCLEPILOT_CONFORMANCE
      if (!file) throw new Error(usage(name))
      return conformance(a, readJson(file))
    }
  }

  if (name === "emit" && f["dry-run"]) {
    const spec = loadRules()
    const source = config().source?.name ?? "local"
    return json({
      mode: "预演",
      source,
      type: a,
      routed: spec.rules
        .filter((r: Payload) => matches(r, source, a))
        .map((r: Payload) => ({ rule: r.name, agent: r.to, worker: spec.agents[r.to].worker })),
    })
  }
  const cfg = config()
  const hub = new Hub(cfg)
  switch (name) {
    case "mcp":
      return mcp(hub)
    case "doctor": {
      const health = await hub.request("/healthz", undefined, null)
      ensure(health.ok, "中台健康检查失败")
      console.log("中台在线 " + cfg.url + "\n登录服务 " + (serviceActive(HOME) ? "运行中" : "未运行"))
      if (cfg.hub) console.log("规则 " + loadRules().rules.length + " 条")
      if (cfg.owner) printStatus(await hub.call("status", {}))
      else console.log("工作节点 " + cfg.worker?.name)
      return
    }
    case "try":
      return tryDemo(hub)
    case "emit": {
      const { key, id, ...rest } = f
      const event = { type: a, id: id ?? randomUUID(), ...rest }
      return json(await hub.request("/v1/events", event, key ?? cfg.source?.key ?? null))
    }
    case "tell":
    case "ask": {
      if (name === "ask") ensure(f.task, usage(name))
      const input = readFileSync(0, "utf8").trim()
      ensure(input, "标准输入不能为空")
      return json(
        await hub.call(
          name,
          name === "ask" ? { task: f.task, ask: JSON.parse(input) } : { key: a, text: input, task: f.task },
        ),
      )
    }
    case "answer": {
      ensure(!(b && f.text), usage(name))
      return json(
        await hub.call(name, {
          card: positive(a),
          ...(b ? { choice: positive(b) - 1 } : f.text ? { text: f.text } : {}),
        }),
      )
    }
    case "resolve":
      return json(await hub.call(name, { card: positive(a), reason: b }))
    case "stop":
      return json(await hub.call(name, { run: positive(a) }))
    case "pause":
    case "resume":
    case "replay":
    case "run": {
      if (name === "replay") ensure(f.since, usage(name))
      const result = await hub.call(name, { rule: a, ...f })
      json(result)
      if (name === "resume" && result.paused?.skipped?.count)
        console.log("补跑可用 cyclepilot replay " + arg(a) + " --since " + result.paused.since)
      return
    }
    case "status":
      return (f.json ? json : printStatus)(await hub.call(name, {}))
    case "runs": {
      const page = await hub.call(name, { rule: a, before: f.before ? positive(f.before) : undefined })
      if (f.json) return json(page)
      return printRuns(page, a)
    }
    case "why":
      return (f.json ? json : printWhy)(await hub.call(name, { run: positive(a) }))
    case "wakeups": {
      const report = await wakeups(hub, a, positive(f.limit ?? "100"))
      if (f.json) return json(report)
      console.log("已检查 " + report.count + " 轮")
      for (const g of report.groups)
        console.log(
          g.rule +
            " · " +
            g.reason +
            "  " +
            g.count +
            " 轮  曾失败 " +
            g.failed +
            "  用量 " +
            JSON.stringify(g.usage),
        )
      return
    }
    default:
      throw new Error("未实现的命令 " + name)
  }
}
