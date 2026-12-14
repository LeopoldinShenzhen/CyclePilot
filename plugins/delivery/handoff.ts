import type { Journal } from "./delivery.ts"
import { hasLabel } from "./input.ts"

export const retryKey = "delivery-retry"
export const dueNotice = 30 * 60000
type WorkContext = {
  events?: Array<{ receivedAt?: string; type?: string; id?: string }>
  timers?: Array<{ key: string; about?: string }>
}
export function needsAttention(pr: any, status: any, now = Date.now()) {
  return (
    hasLabel(pr, "deliver-attended") &&
    !hasLabel(pr, "deliver") &&
    (pr.state !== "closed" || pr.merged === true) &&
    status?.state === "failure" &&
    now - Date.parse(status.created_at) >= dueNotice
  )
}

function natural(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0
}

export function retryData(subject: string, journal: Journal, now = Date.now()) {
  const { check, started, unavailable = 0, failures = 0, syncs = 0, shippingSince } = journal
  // Keep retry history in the timer as well as the local journal. Never include
  // review contents, external commands, paths, tokens or administrative options.
  const about = JSON.stringify({
    subject,
    started,
    github: unavailable,
    execution: failures,
    check,
    syncs,
    shippingSince,
  })
  return { key: retryKey, at: new Date(now + 60000).toISOString(), about }
}

export function handoff(subject: string, context: WorkContext, stored: Journal, now = Date.now()): Journal {
  const current = context.events?.filter((event) => !event.type?.endsWith(".unacknowledged")) ?? []
  const request = current.map((e) => Date.parse(e.receivedAt ?? "")).filter(Number.isFinite)
  const stamp = request.length ? Math.max(...request) : 0
  if (stamp && (!stored.started || stamp > stored.started)) {
    return {
      started: stamp,
      ledger: stored.ledger,
      finished: stored.finished,
      waitingAuto: stored.waitingAuto,
    }
  }
  if (stored.started) return stored
  const scheduled = context.timers?.find((timer) => timer.key === retryKey)
  if (scheduled?.about && !current.length) {
    try {
      const timer = JSON.parse(scheduled.about)
      if (
        subject === timer.subject &&
        natural(timer.started) &&
        timer.started <= now &&
        natural(timer.github) &&
        natural(timer.execution)
      ) {
        const { check } = timer
        const state: Journal = {
          ...stored,
          started: timer.started,
          unavailable: timer.github,
          failures: timer.execution,
        }
        if (natural(timer.syncs)) state.syncs = timer.syncs
        if (natural(timer.shippingSince)) state.shippingSince = timer.shippingSince
        if (check && /^[0-9a-f]{40}$/.test(check.head) && natural(check.since) && natural(check.began)) {
          state.check = {
            head: check.head,
            since: check.since,
            began: check.began,
            restarted: check.restarted === true,
          }
          if (natural(check.after)) state.check.after = check.after
          if (natural(check.rerun?.id) && natural(check.rerun?.attempt) && natural(check.rerun?.at))
            state.check.rerun = {
              id: check.rerun.id,
              attempt: check.rerun.attempt,
              at: check.rerun.at,
            }
        }
        return state
      }
    } catch {
      // A prior version may only have stored the subject.
    }
  }
  return { ...stored, started: stamp || now }
}

export function spendRetry(state: Journal, outage: boolean) {
  const field = outage ? "unavailable" : "failures"
  state[field] = (state[field] ?? 0) + 1
  return state[field] < (outage ? 60 : 5)
}
