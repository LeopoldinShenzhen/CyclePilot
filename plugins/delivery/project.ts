import { execFileSync } from "node:child_process"
import { matchesGlob } from "node:path/posix"

export type Reviewer = { model?: string; effort?: string; command?: string[] }
export interface Project {
  repo: string
  internal: string[]
  admin_merge: string[]
  ready_after_review?: boolean
  check: { workflow: string; job: string; follow_main?: boolean; ready_after_review?: boolean }
  ship?: { workflow: string }
  review: Reviewer & {
    points: string
    status: string
    xhigh: string[]
    trusted: number[]
    agents: Record<string, Reviewer | null>
  }
  health?: { url: string; require?: Record<string, unknown>; field: string; pattern: string }
}

export function requireValid(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message)
}

export function repository(name: string) {
  requireValid(
    /^[a-zA-Z0-9][\w.-]*\/[\w-][\w.-]*$/.test(name) && !name.split("/").some((n) => n.endsWith(".")),
    "需要指定 owner/repo",
  )
  return name
}
export function sha(value: string) {
  requireValid(/^[a-f0-9]{40}$/i.test(value), "Git 提交编号无效")
  return value
}
export function reviewer(value: any): Reviewer {
  if (typeof value === "string") value = { model: value }
  requireValid(value && !Array.isArray(value) && typeof value === "object", "审查配置无效")
  requireValid(
    Object.keys(value).every((key) => ["model", "command", "effort"].includes(key)),
    "审查配置含未知字段",
  )
  const { model, effort, command } = value
  for (const item of [model, effort])
    if (item !== undefined)
      requireValid(typeof item === "string" && /^[\w][\w./-]*$/.test(item), "模型或审查深度无效")
  if (command !== undefined)
    requireValid(
      !model &&
        !effort &&
        Array.isArray(command) &&
        command.length &&
        command.every((s) => typeof s === "string" && s.length),
      "审查命令必须是非空参数数组，且不能同时指定模型",
    )
  return value
}
function patterns(value: unknown): string[] {
  if (value === undefined) return []
  requireValid(
    Array.isArray(value) && value.every((v) => typeof v === "string" && v.length > 0),
    "路径配置必须是字符串数组",
  )
  return value
}

export function settings(raw: any, local = false): Project {
  const { review: r, health, check, ship } = raw
  repository(raw.repo)
  requireValid(
    typeof r?.points === "string" &&
      /^[\w.\-/\u0080-\uffff]+$/.test(r.points) &&
      !r.points.split("/").includes(".."),
    "需要 review.points",
  )
  const agents = r.agents ?? {},
    trusted = r.trusted ?? []
  requireValid(typeof agents === "object" && !Array.isArray(agents), "review.agents 需要名称映射")
  for (const value of [check?.follow_main, check?.ready_after_review, raw.ready_after_review]) {
    requireValid(value === undefined || typeof value === "boolean", "CI 设置必须是布尔值")
  }
  requireValid(
    r.status === undefined || (typeof r.status === "string" && r.status.trim().length > 0),
    "审查状态名称无效",
  )
  requireValid(
    Array.isArray(trusted) && trusted.every((n) => Number.isSafeInteger(n) && n > 0),
    "trusted 必须是 GitHub 数字账号列表",
  )
  for (const [name, value] of Object.entries(agents)) {
    requireValid(
      trusted.length > 0 && /^[a-z][a-z0-9-]*$/.test(name),
      "按 Agent 审查需要指定可信账号与合法名称",
    )
    if (value !== null) reviewer(value)
  }
  reviewer({ command: r.command, model: r.model, effort: r.effort })
  if (check)
    requireValid(
      /^[\w.-]+\.ya?ml$/.test(check.workflow) && typeof check.job === "string" && check.job,
      "检查工作流或任务名无效",
    )
  if (ship) requireValid(/^[\w.-]+\.ya?ml$/.test(ship.workflow), "发布工作流无效")
  if (health) {
    const url = new URL(health.url)
    requireValid(
      !url.username &&
        !url.password &&
        (url.protocol === "https:" || (local && url.protocol === "http:" && url.hostname === "127.0.0.1")),
      "健康检查仅支持 HTTPS 或显式启用的本地测试",
    )
    requireValid(
      typeof health.field === "string" && typeof health.pattern === "string",
      "健康检查需要 field 和 pattern",
    )
    new RegExp(health.pattern.replace("(?P<sha>", "(?<sha>"))
  }
  return {
    ...raw,
    ready_after_review: check?.ready_after_review ?? raw.ready_after_review ?? false,
    check: check ?? { workflow: "check.yml", job: "check" },
    admin_merge: patterns(raw.admin_merge),
    internal: patterns(raw.internal),
    review: { ...r, status: r.status ?? "agent-review", agents, trusted, xhigh: patterns(r.xhigh) },
  }
}

export function matches(path: string, patterns: string[]) {
  return patterns.some((pattern) => matchesGlob(path, pattern))
}

export function gitBuffer(cwd: string, args: string[], input?: string) {
  return execFileSync(
    "git",
    ["-c", "core.hooksPath=", "-c", "diff.external=", "-c", "core.quotePath=false", ...args],
    {
      cwd,
      input,
      windowsHide: true,
      timeout: 120000,
      maxBuffer: 128 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_NO_REPLACE_OBJECTS: "1" },
    },
  )
}
export function git(cwd: string, ...args: string[]) {
  return gitBuffer(cwd, args).toString().trimEnd()
}

export function readMainSettings(root: string, local = false, ref = "refs/remotes/origin/main") {
  return settings(JSON.parse(git(root, "show", ref + ":ops/delivery.json")), local)
}

export type Change = { file: string; from: string; to: string; status: string }
export function changes(root: string, base: string, head: string) {
  const rows = git(
    root,
    "diff",
    "--raw",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "-z",
    sha(base),
    sha(head),
    "--",
  ).split("\0")
  const result: Change[] = []
  for (let i = 0; i + 1 < rows.length; i += 2) {
    const [from, to, , , status] = rows[i].slice(1).split(" ")
    result.push({ file: rows[i + 1], from, to, status })
  }
  return result
}
export function ordinary(change: Change) {
  return [change.from, change.to].every((mode) => mode === "100644" || mode === "000000")
}
export function ancestor(root: string, base: string, head: string) {
  try {
    git(root, "merge-base", "--is-ancestor", sha(base), sha(head))
    return true
  } catch {
    return false
  }
}
export function releaseRequired(root: string, live: string, target: string, internal: string[]) {
  if (!ancestor(root, live, target)) return true
  return changes(root, live, target).some((c) => !ordinary(c) || !matches(c.file, internal))
}

export async function liveRelease(project: Project, request: typeof fetch = fetch) {
  const h = project.health
  if (!h) return null
  try {
    const res = await request(h.url, {
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      cache: "no-store",
    })
    if (!res.ok || res.redirected) return null
    const data = await res.json()
    if (!Object.entries(h.require ?? {}).every(([k, v]) => Object.hasOwn(data, k) && data[k] === v))
      return null
    const release = data[h.field]
    if (typeof release !== "string") return null
    const match = new RegExp(h.pattern.replace("(?P<sha>", "(?<sha>")).exec(release)
    const commit = match?.groups?.sha ?? match?.[1] ?? match?.[0]
    return commit && /^[a-f0-9]{7,40}$/i.test(commit) ? { sha: commit, release } : null
  } catch {
    return null
  }
}
