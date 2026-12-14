const ranges = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
]
const calendars = new Map<string, Intl.DateTimeFormat>()
const schedules = new Map<string, number[][]>()
export function schedule(expression: string) {
  const previous = schedules.get(expression)
  if (previous) return previous
  const parts = expression.trim().split(/\s+/)
  if (parts.length !== 5) throw Error("Cron 需要五段")
  const result = parts.map((part, i) => {
    const [lo, hi] = ranges[i]
    const values = new Set<number>()
    for (const item of part.split(",")) {
      const match = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(item)
      if (!match) throw Error("Cron 格式错误 " + item)
      const a = match[1] === "*" ? lo : Number(match[1]),
        b = match[2] ? Number(match[2]) : match[1] === "*" || match[3] ? hi : a
      const step = Number(match[3] ?? 1)
      if (step < 1 || a < lo || b > hi || a > b || (match[1] === "*" && match[2]))
        throw Error("Cron 超出范围 " + item)
      for (let v = a; v <= b; v += step) values.add(i === 4 && v === 7 ? 0 : v)
    }
    return Array.from(values).sort((a, b) => a - b)
  })
  if (schedules.size > 1000) schedules.clear()
  schedules.set(expression, result)
  return result
}
function wall(ms: number, tz: string) {
  let cal = calendars.get(tz)
  if (!cal) {
    cal = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
    calendars.set(tz, cal)
  }
  const [m, d, y, h, n] = cal.format(ms).match(/\d+/g)!.map(Number)
  return Date.UTC(y, m - 1, d, h, n)
}
// Iterate calendar dates, resolving each wall time to its earliest valid UTC instant.
function search(expression: string, timezone: string, base: string, direction: 1 | -1) {
  const [minutes, hours, days, months, week] = schedule(expression)
  const start = Math.floor(Date.parse(base) / 60000) * 60000,
    here = wall(start, timezone)
  const ordered = (xs: number[]) => (direction === 1 ? xs : xs.slice().reverse())
  const day = 86400000
  // Ten years covers leap day even across a non-leap century.
  for (let i = 0; i < 3660; i++) {
    const midnight = Math.floor(here / day) * day + i * day * direction,
      date = new Date(midnight)
    if (!months.includes(date.getUTCMonth() + 1)) continue
    const a = days.includes(date.getUTCDate()),
      b = week.includes(date.getUTCDay())
    if (!(days.length === 31 || week.length === 7 ? a && b : a || b)) continue
    const offsets = new Set(
      [-1, 0, 1].map((k) => {
        const t = midnight + k * day
        return wall(t, timezone) - t
      }),
    )
    for (const h of ordered(hours))
      for (const m of ordered(minutes)) {
        const target = midnight + 60000 * (h * 60 + m)
        if ((direction === 1 && target <= here) || (direction === -1 && target > here && offsets.size === 1))
          continue
        const first = Math.min(
          ...[...offsets].map((o) => target - o).filter((t) => wall(t, timezone) === target),
        )
        if (Number.isFinite(first) && (direction === 1 ? first > start : first <= start))
          return new Date(first).toISOString()
      }
  }
  throw Error("找不到可执行的定时日期 " + expression)
}
export const nextCron = (expression: string, timezone: string, after: string) =>
  search(expression, timezone, after, 1)
export const lastCron = (expression: string, timezone: string, at: string) =>
  search(expression, timezone, at, -1)
