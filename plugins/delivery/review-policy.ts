import { matches, reviewer, requireValid, type Project, type Reviewer } from "./project.ts"

export function submission(statuses: any[], number: number, trusted: number[]) {
  const status = statuses.find(
    (item) => item.context === "delivery-agent/" + number && trusted.includes(item.creator?.id),
  )
  return status?.state === "success" && /^[a-z][a-z0-9-]*$/.test(status.description)
    ? String(status.description)
    : null
}

export function reviewPlan(
  config: Project,
  paths: string[],
  statuses: any[],
  number: number,
  forced: boolean,
  shared?: any,
): Reviewer[] {
  const r = config.review
  const strict = forced || paths.some((path) => matches(path, r.xhigh))
  if (shared) {
    const trusted = shared.trusted_submitters ?? []
    requireValid(
      Array.isArray(trusted) && trusted.every((id) => Number.isSafeInteger(id) && id > 0),
      "共享审查策略的 trusted_submitters 无效",
    )
    requireValid(!Object.keys(shared.agents ?? {}).length || trusted.length, "共享策略必须指定可信账号")
    const agent = submission(statuses, number, trusted)
    const mapped = agent && Object.hasOwn(shared.agents ?? {}, agent) ? shared.agents[agent] : undefined
    const group = strict && !mapped?.length ? shared.default : (mapped ?? shared.low_risk ?? shared.default)
    requireValid(Array.isArray(group) && (group.length || (!strict && mapped)), "缺少有效的审查器")
    return group.map((name) => {
      requireValid(Object.hasOwn(shared.reviewers, name), "共享策略缺少审查器 " + name)
      return reviewer(shared.reviewers[name])
    })
  }
  const agent = submission(statuses, number, r.trusted)
  if (agent && Object.hasOwn(r.agents, agent)) {
    const choice = r.agents[agent]
    if (choice) return [choice]
    if (!strict) return []
  }
  return [{ command: r.command, model: r.model, effort: r.effort }]
}
