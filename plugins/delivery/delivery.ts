import { join } from "node:path"
import {
  ancestor,
  git,
  liveRelease,
  readMainSettings,
  releaseRequired,
  requireValid,
  sha,
  type Project,
} from "./project.ts"
import { fetchObjects, github, readShared, type Api } from "./github.ts"
import { checkPull, deployed, freshCheck, ready, type CheckState, DeploymentFailed } from "./checks.ts"
import { evaluate, inspectRange, pushedFix, reviewPoints, snapshot, synchronizedParent } from "./review.ts"
import { addLedger, decisions, fingerprint, type Ledger } from "./ledger.ts"
import { reviewPlan } from "./review-policy.ts"
import { bound, hasLabel, question } from "./input.ts"
import { exclusive } from "./lock.ts"
import { needsAttention } from "./handoff.ts"

export interface Options {
  repo: string
  number: number
  folder: string
  context: any
  auto?: boolean
  toolkit?: string
  reviewStatus?: string
  policy?: string
  local?: boolean
  deferReturns?: boolean
  progress?: (snapshot: object) => void
}
export interface Journal {
  check?: CheckState
  ledger?: Ledger
  waitingAuto?: string
  finished?: string
  syncs?: number
  shippingSince?: number
  failures?: number
  unavailable?: number
  started?: number
  pendingHead?: string
  reviewStatus?: string
  awaitingReview?: string
  cleaning?: string
  approval?: string
}
export type Outcome = {
  summary: string
  wait?: boolean
  issue?: ReturnType<typeof question>
  failed?: boolean
  details?: string
  quiet?: boolean
  head?: string
  acknowledge?: boolean
}
export type Dependencies = {
  api: Api
  fetch?: typeof fetchObjects
  lock?: (task: () => Promise<any>) => Promise<any>
}

function writable(pr: any, repo: string) {
  requireValid(
    pr.head.repo?.full_name === repo && pr.base.repo?.full_name === repo && pr.base.ref === "main",
    "仅处理同一仓库中指向 main 的分支",
  )
}
function reviewText(ledger: Ledger) {
  return ledger.findings
    .map((f) => "[" + f.level + "] " + f.title + "\n" + f.how + "\n" + f.text)
    .join("\n\n")
}
const blocked = (l: Ledger) => l.findings.some((f) => f.level !== "低")

async function review(
  options: Options,
  api: Api,
  state: Journal,
  project: Project,
  pr: any,
  base: string,
  head: string,
  root: string,
) {
  const { number, folder, policy } = options
  const range = inspectRange(root, base, head, project)
  const past = state.ledger
  const rolledBack = Boolean(past && !ancestor(root, past.head, head))
  const forced = hasLabel(pr, "deliver-review") || rolledBack
  const shared = policy ? await readShared(policy) : undefined
  const trust: number[] = shared?.trusted_submitters ?? project.review.trusted
  let statuses = trust.length ? await api.pages("commits/" + head + "/statuses") : []
  if (
    trust.length &&
    !statuses.some(
      (entry) => entry.context === "delivery-agent/" + number && trust.includes(entry.creator?.id),
    )
  ) {
    const original = synchronizedParent(root, base, head)
    if (original) statuses = await api.pages("commits/" + original + "/statuses")
  }
  const plan = reviewPlan(
    project,
    range.entries.map((c) => c.file),
    statuses,
    number,
    forced,
    shared,
  )
  const points = reviewPoints(root, base, project)
  const reviewers = plan.map((reviewer) =>
    reviewer.command
      ? "command/" + fingerprint(reviewer.command).slice(0, 12)
      : "codex/" + (reviewer.model ?? "gpt-6.2-sol") + "@" + (reviewer.effort ?? "high"),
  )
  const signature = fingerprint([reviewers, points, project.review.xhigh, project.internal])
  let recheck = false
  if (past && past.policy === signature && !rolledBack) {
    if (blocked(past)) {
      const response = decisions(pr.body ?? "", past)
      if (response === "pending")
        return { pending: true, ledger: past, reason: "审查记录未完整填写，若内容被修改请先恢复原清单" }
      const revised = pushedFix(root, past.head, head, project, past.findings)
      if (response === "fixed" && !revised)
        return { pending: true, ledger: past, reason: "已标记修复，等待新的代码提交" }
      if (!revised || !(range.high || forced) || past.round >= 2) return { pending: false, ledger: past }
      recheck = true
    } else if (past.base === base && past.head === head && !(past.exempt && forced))
      return { pending: false, ledger: past }
  }
  const exempt = !plan.length || (range.docsRemoved && !forced && !range.high)
  const ledger: Ledger = {
    base,
    head,
    policy: signature,
    findings: [],
    sessions: [],
    round: recheck ? 2 : 1,
    sequence: (past?.sequence ?? past?.round ?? 0) + 1,
    reviewers,
    exempt,
  }
  if (!exempt) {
    const incremental = Boolean(
      past &&
        past.head !== head &&
        past.base === base &&
        past.policy === signature &&
        !rolledBack &&
        !blocked(past) &&
        !past.exempt,
    )
    const slice = incremental ? inspectRange(root, past!.head, head, project) : range
    const view = snapshot(
      root,
      base,
      head,
      join(folder, "reviews"),
      slice,
      recheck ? past?.snapshot : undefined,
    )
    if ((range.high || forced) && !recheck) ledger.snapshot = view.cwd
    for (const [index, reviewer] of plan.entries()) {
      const result = evaluate(
        recheck && !reviewer.command ? { ...reviewer, effort: "medium" } : reviewer,
        view,
        points,
        recheck ? past?.sessions[index] : undefined,
        past?.findings,
        Boolean(ledger.snapshot),
        recheck,
      )
      ledger.findings.push(...result.findings)
      ledger.sessions.push(result.session)
    }
  }
  if (ledger.findings.length || recheck) {
    const now = await api.call("pulls/" + number)
    requireValid(now.head.sha === head && hasLabel(now, "deliver"), "审查期间提交或标签已改变")
    const body = addLedger(now.body ?? "", ledger)
    requireValid(body.length <= 65536, "审查清单超过 GitHub 描述长度")
    await api.call("pulls/" + number, "PATCH", { body })
  }
  state.ledger = ledger
  return { pending: blocked(ledger), ledger }
}

async function verifyToolkit(repo: string, name: string, api: Api, base: string) {
  if (repo === name) return
  const tool = github(name)
  const [latest, path] = await Promise.all([
    tool.call("commits/main"),
    api.call("contents/ops/delivery?ref=" + base),
  ])
  const files = await tool.call("contents/plugins/delivery?ref=" + sha(latest.sha))
  requireValid(
    Array.isArray(path) &&
      Array.isArray(files) &&
      files.length > 0 &&
      files.every((f) => path.some((v) => v.name === f.name && v.sha === f.sha)),
    "交付工具与可信 main 中的最新版本不一致",
  )
}

export async function deliver(options: Options, state: Journal, deps: Dependencies): Promise<Outcome> {
  const { repo, number, folder, context } = options,
    { api } = deps
  const subject = repo + "#" + number
  const issuePath = "issues/" + number,
    pullPath = "pulls/" + number
  const current = () => api.call(pullPath)
  const issue = await api.call(issuePath)
  const progress = (phase: string, extra: object = {}) =>
    options.progress?.({
      repo,
      number,
      phase,
      at: new Date().toISOString(),
      head: state.check?.head,
      ...extra,
    })
  const remove = async (label: string) => {
    if (!hasLabel(issue, label)) return
    try {
      await api.call(issuePath + "/labels/" + label, "DELETE")
    } catch (error) {
      if (hasLabel(await api.call(issuePath), label)) throw error
    }
  }
  const clear = async () => {
    // Drop the trigger first so an interrupted cleanup cannot turn review-only into a merge.
    for (const label of ["deliver", "deliver-review", "deliver-attended"]) await remove(label)
  }
  const idle = { summary: "没事可做：" + subject + " 当前没有交付任务", quiet: true }
  if (!issue.pull_request) {
    if (!hasLabel(issue, "ask-owner") || issue.state !== "open") return idle
    if (context.answers?.some((a: any) => a.about === JSON.stringify({ subject }))) {
      await remove("ask-owner")
      return { summary: subject + " 已收到答复，未向 GitHub 发送评论" }
    }
    return { summary: subject + " 等待答复", issue: question(issue) }
  }
  let pr = await current()
  if (!hasLabel(pr, "deliver")) {
    if (state.cleaning === pr.head.sha) {
      await clear()
      return { summary: subject + " 标签已整理", quiet: true }
    }
    if (
      hasLabel(pr, "deliver-attended") &&
      context.events?.some((e: any) => e.type.endsWith(".unacknowledged"))
    ) {
      const last = (await api.pages("commits/" + sha(pr.head.sha) + "/statuses")).find(
        (s) => s.context === "delivery",
      )
      if (needsAttention(pr, last)) {
        return {
          summary: subject + " 交付已退回超过半小时，请核实",
          failed: true,
          head: pr.head.sha,
          acknowledge: true,
          details: "退回原因：" + (last.description || "请查看执行记录") + "\n" + pr.html_url,
        }
      }
    }
    return idle
  }
  writable(pr, repo)
  const head = sha(pr.head.sha)
  state.pendingHead = head
  const status = async (context: string, value: "success" | "failure" | "pending", description: string) => {
    await api.call("statuses/" + head, "POST", {
      context,
      state: value,
      description: bound(description, 135),
    })
  }
  const disable = async (item: any) => {
    if (item.auto_merge || state.waitingAuto === item.head.sha) {
      if (item.auto_merge)
        try {
          await api.cancelAuto(number)
        } catch {}
      let confirmed = false
      for (let attempt = 0; attempt < 3 && !confirmed; attempt++) {
        try {
          const readback = await current()
          confirmed = Object.hasOwn(readback, "auto_merge") && readback.auto_merge === null
        } catch {}
      }
      requireValid(confirmed, "无法确认自动合并已经关闭")
    }
    delete state.waitingAuto
  }
  const decline = async (message: string, details?: string): Promise<Outcome> => {
    const latest = await current()
    if (!latest.merged && latest.head.sha === head) await disable(latest)
    await status("delivery", "failure", message)
    if (latest.head.sha === head && hasLabel(latest, "deliver")) {
      if (options.deferReturns || hasLabel(issue, "deliver-attended"))
        await api.call(issuePath + "/labels", "POST", { labels: ["deliver-attended"] })
      await remove("deliver")
    }
    progress("returned", { detail: message })
    return {
      summary: subject + " " + message,
      failed: true,
      head,
      details,
      quiet: options.deferReturns || hasLabel(issue, "deliver-attended"),
    }
  }
  if (!pr.merged && pr.state !== "open") {
    await status("delivery", "failure", "PR 已关闭")
    progress("returned", { detail: "PR 已关闭", head })
    state.cleaning = head
    await clear()
    return { summary: subject + " 未合并即关闭", failed: true, quiet: true }
  }

  const root = join(folder, "objects.git")
  const refs = (deps.fetch ?? fetchObjects)(root, repo, number)
  const base = sha(refs.base)
  if (refs.head !== head) return { summary: "提交已更新，稍后重新读取", wait: true }
  const project = readMainSettings(root, options.local, base)
  requireValid(project.repo === repo, "main 中登记的仓库与当前规则不符")
  const reviewStatus = options.reviewStatus ?? project.review.status
  state.reviewStatus = reviewStatus
  requireValid(reviewStatus !== "delivery" && !reviewStatus.startsWith("delivery-agent/"), "审查状态名冲突")
  const wait = (summary: string): Outcome => ({ wait: true, head, summary: subject + " " + summary })
  async function syncBranch() {
    const count = state.syncs ?? 0
    if (count >= 3) return decline("main 持续变化，暂停自动同步")
    state.syncs = count + 1
    progress("sync")
    try {
      await api.call(pullPath + "/update-branch", "PUT", { expected_head_sha: head })
    } catch (error) {
      if ((await current()).head.sha === head) throw error
    }
    return wait("正在同步 main")
  }

  async function ship(item: any): Promise<Outcome> {
    const merge = sha(item.merge_commit_sha)
    state.shippingSince ??= Date.now()
    progress("ship", { merge })
    if (state.finished !== merge) {
      if (Date.now() - state.shippingSince > 1800000) return decline("等待发布或健康检查超时")
      if (project.ship) {
        try {
          const gate = await deployed(
            api,
            project.ship.workflow,
            merge,
            project.health
              ? (commit) => ancestor(root, merge, commit) && ancestor(root, commit, base)
              : undefined,
          )
          if (gate === "waiting") return wait("等待发布工作流")
          if (gate !== "passed") {
            const actual = await liveRelease(project)
            if (!actual) return wait("后续版本已发布，等待线上版本确认")
            let version = actual.sha
            if (version.length !== 40) {
              try {
                version = sha(git(root, "rev-parse", "--verify", version + "^{commit}"))
              } catch {
                return wait("正在核对后续发布的提交")
              }
            }
            if (!ancestor(root, gate.target, version) || !ancestor(root, version, base))
              return wait("等待线上版本包含后续发布")
          }
        } catch (error) {
          if (error instanceof DeploymentFailed) return decline(error.message)
          throw error
        }
      }
      if (project.health) {
        const live = await liveRelease(project)
        if (!live) return wait("等待健康版本")
        let healthy: string | undefined
        if (live.sha.length === 40) healthy = live.sha
        else {
          try {
            healthy = sha(git(root, "rev-parse", "--verify", live.sha + "^{commit}"))
          } catch {
            try {
              healthy = sha((await api.call("commits/" + live.sha)).sha)
            } catch {}
          }
        }
        if (!healthy) return wait("线上版本尚未识别")
        if (healthy !== merge) {
          // A later deployment counts only if it includes the merge on main.
          if (!ancestor(root, healthy, base)) return wait("等待线上版本进入 main")
          if (!ancestor(root, merge, healthy) && releaseRequired(root, healthy, merge, project.internal))
            return wait("等待线上版本包含本次改动")
        }
      }
      await status(
        "delivery",
        "success",
        project.health ? "合并与线上版本核验完成" : "已合并，无线上核验配置",
      )
      state.finished = merge
    }
    state.cleaning = head
    await clear()
    progress("done", { merge })
    return {
      summary: subject + (project.health ? " 已合并并核验线上版本" : " 已完成合并，未配置线上核验"),
      head,
    }
  }

  if (pr.merged) return ship(pr)
  if (state.check?.head !== head) {
    const started = state.started ?? Date.now()
    state.check = { ...freshCheck(head), began: started }
    state.failures = 0
    state.unavailable = 0
    state.shippingSince = undefined
    await status("delivery", "pending", "正在检查候选提交")
  }
  if (pr.auto_merge && (state.waitingAuto !== head || hasLabel(pr, "deliver-review"))) await disable(pr)
  if (pr.auto_merge && state.waitingAuto === head && options.toolkit) {
    try {
      await verifyToolkit(repo, options.toolkit, api, base)
    } catch (error) {
      await disable(pr)
      throw error
    }
  }
  if (!ancestor(root, base, head) && (project.check.follow_main !== false || state.ledger?.head !== head)) {
    if (pr.auto_merge) await disable(pr)
    return syncBranch()
  }
  const only = hasLabel(pr, "deliver-review")
  if (pr.draft && !only && !project.ready_after_review) await ready(api, number, project, state.check)
  progress("review")
  const result = await review(options, api, state, project, pr, base, head, root)
  pr = await current()
  if (pr.merged) return ship(pr)
  if (pr.head.sha !== head || !hasLabel(pr, "deliver")) {
    await status("delivery", "failure", "交付已撤回或提交已改变")
    return idle
  }
  writable(pr, repo)
  if (result.pending) {
    await status(reviewStatus, "failure", "审查记录待处理")
    state.awaitingReview = head
    return decline(result.reason ?? "请在 PR 审查记录逐项填写处理说明", reviewText(result.ledger))
  }
  if (!only && hasLabel(pr, "deliver-review")) {
    await disable(pr)
    return wait("切换为只审查模式")
  }
  if (only) {
    await disable(pr)
    await status("delivery", "success", "只审查完成")
    state.cleaning = head
    await clear()
    return { summary: subject + " 已完成只读审查", head }
  }
  if (pr.draft && project.ready_after_review) await ready(api, number, project, state.check)
  progress("check")
  try {
    if ((await checkPull(api, number, project, state.check)) === "waiting") {
      progress("retrying", { detail: "checks" })
      return wait("等待必需检查")
    }
  } catch (error: any) {
    if (
      error.message.startsWith("当前提交的完整检查") ||
      error.message.startsWith("必需检查") ||
      error.message.startsWith("重跑请求")
    )
      return decline(error.message)
    throw error
  }
  const lock = deps.lock ?? ((task) => exclusive(join(folder, "..", "merge.lock"), task))
  const outcome: Outcome | undefined = await lock(async () => {
    const latest = await current()
    writable(latest, repo)
    if (latest.merged) {
      pr = latest
      return
    }
    if (
      latest.state !== "open" ||
      latest.draft ||
      !hasLabel(latest, "deliver") ||
      latest.head.sha !== head ||
      hasLabel(latest, "deliver-review")
    ) {
      await disable(latest)
      await status("delivery", "failure", "提交或交付条件已改变")
      return hasLabel(latest, "deliver") ? wait("重新检查交付条件") : idle
    }
    if (options.toolkit) {
      try {
        await verifyToolkit(repo, options.toolkit, api, base)
      } catch (error) {
        await disable(latest)
        throw error
      }
    }
    if (project.check.follow_main !== false && latest.base.sha !== base) {
      await disable(latest)
      return syncBranch()
    }
    const checkpoint = fingerprint([reviewStatus, head, base, result.ledger.policy])
    if (state.approval !== checkpoint) {
      await status(
        reviewStatus,
        "success",
        result.ledger.exempt ? "本次改动符合免审策略，必需检查已完成" : "审查与必需检查均已完成",
      )
      state.approval = checkpoint
    }
    progress("merge")
    if (!latest.auto_merge) {
      const mode = project.admin_merge.includes(latest.user?.login)
        ? "admin"
        : options.auto
          ? "automatic"
          : "manual"
      if (mode === "automatic") state.waitingAuto = head
      try {
        await api.merge(number, head, mode)
      } catch (error) {
        const observed = await current()
        if (!observed.merged && !observed.auto_merge) {
          const rejected =
            mode === "automatic" &&
            /\b(?:clean|unstable) status\b.*enablePullRequestAutoMerge/i.test(String(error))
          if (!rejected) throw error
          writable(observed, repo)
          requireValid(
            observed.state === "open" &&
              !observed.draft &&
              observed.head.sha === head &&
              observed.base.sha === latest.base.sha &&
              hasLabel(observed, "deliver") &&
              !hasLabel(observed, "deliver-review"),
            "自动合并回退时 PR 条件已变化",
          )
          try {
            await api.merge(number, head, "manual")
          } catch (fallbackFailure) {
            if (!(await current()).merged) throw fallbackFailure
          }
        }
      }
    }
    pr = await current()
    if (!pr.merged) return wait("等待合并完成")
  })
  return outcome ?? ship(pr)
}
