import { GitHubUnavailable, type Api } from "./github.ts"
import { requireValid, type Project } from "./project.ts"

export type CheckState = {
  head: string
  began: number
  since: number
  after?: number
  restarted?: boolean
  rerun?: { id: number; attempt: number; at: number }
}
export type Gate = "passed" | "waiting"
export function freshCheck(head: string, start = Date.now()): CheckState {
  return { head, since: start, began: start }
}
async function workflow(api: Api, file: string, head: string, event: string, number?: number) {
  const rows = await api.call(
    "actions/workflows/" + file + "/runs?head_sha=" + head + "&event=" + event + "&per_page=100",
  )
  return (rows.workflow_runs as any[])
    .filter(
      (r) =>
        r.head_sha === head &&
        r.event === event &&
        (!number || !r.pull_requests?.length || r.pull_requests.some((p: any) => p.number === number)),
    )
    .sort((a, b) => b.id - a.id || b.run_attempt - a.run_attempt)[0]
}
export async function ready(api: Api, number: number, config: Project, state: CheckState, reset = false) {
  const latest = await workflow(api, config.check.workflow, state.head, "pull_request", number)
  if (reset) await api.ready(number, true)
  state.after = latest?.id ?? 0
  state.since = Date.now()
  await api.ready(number, false)
}

async function jobs(api: Api, run: number) {
  const result: any[] = []
  for (let page = 1; page <= 100; page++) {
    const response = await api.call("actions/runs/" + run + "/jobs?filter=latest&per_page=100&page=" + page)
    result.push(...response.jobs)
    if (response.jobs.length < 100) return result
  }
  throw new Error("检查任务数量异常")
}

export async function checkPull(
  api: Api,
  number: number,
  project: Project,
  state: CheckState,
): Promise<Gate> {
  const run = await workflow(api, project.check.workflow, state.head, "pull_request", number)
  const now = Date.now(),
    tenMinutes = 10 * 60000
  const belongs = run && run.id > (state.after ?? 0)
  const allJobs = belongs ? await jobs(api, run.id) : []
  const required = allJobs.filter(
    (j) => j.name === project.check.job || j.name.startsWith(project.check.job + " ("),
  )
  if (state.rerun && run?.id === state.rerun.id && (run.run_attempt ?? 1) <= state.rerun.attempt) {
    requireValid(now - state.rerun.at < tenMinutes, "重跑请求未生效")
    return "waiting"
  }
  if (belongs && run.status === "completed") {
    if (
      run.conclusion === "success" &&
      required.length &&
      required.every((job) => job.status === "completed" && job.conclusion === "success")
    )
      return "passed"
    if (!state.rerun && Date.parse(run.updated_at) < state.began && run.conclusion === "failure") {
      try {
        await api.call("actions/runs/" + run.id + "/rerun-failed-jobs", "POST")
      } catch (error) {
        if (error instanceof GitHubUnavailable) throw error
        throw new Error("当前提交的完整检查失败，GitHub 拒绝了重跑请求")
      }
      state.rerun = { id: run.id, attempt: run.run_attempt ?? 1, at: now }
      return "waiting"
    }
    throw new Error("当前提交的完整检查未通过 · " + (run.html_url ?? project.check.workflow))
  }
  if (
    !required.length &&
    now - (belongs ? Date.parse(run.created_at) || state.since : state.since) >= tenMinutes
  ) {
    requireValid(!state.restarted, "必需检查尚未启动，已尝试重新触发一次")
    state.restarted = true
    await ready(api, number, project, state, true)
  }
  return "waiting"
}

export class DeploymentFailed extends Error {}
export async function deployed(
  api: Api,
  workflowName: string,
  commit: string,
  descends?: (commit: string) => boolean,
): Promise<Gate | { target: string }> {
  const run = await workflow(api, workflowName, commit, "push")
  if (run?.status === "completed" && run.head_branch === "main" && run.conclusion === "success")
    return "passed"
  if (run && run.status !== "completed") return "waiting"
  if (!run || ["cancelled", "skipped"].includes(run.conclusion)) {
    if (descends) {
      const later = await api.call(
        "actions/workflows/" + workflowName + "/runs?branch=main&event=push&per_page=100",
      )
      const successor = later.workflow_runs.find(
        (r: any) =>
          r.head_sha !== commit &&
          r.event === "push" &&
          r.head_branch === "main" &&
          r.conclusion === "success" &&
          r.status === "completed" &&
          descends(r.head_sha),
      )
      if (successor) return { target: successor.head_sha }
    }
    return "waiting"
  }
  throw new DeploymentFailed("发布工作流未通过 · " + (run.html_url ?? workflowName))
}
