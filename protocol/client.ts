import type { EventInput, Result } from "./schema.ts"
export class Client {
  url: string
  #key: string
  constructor(url: string, key: string) {
    this.url = url.replace(/\/+$/, "")
    this.#key = key
  }
  async request(path: string, body?: unknown, signal?: AbortSignal) {
    const res = await fetch(this.url + "/v1/" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: "Bearer " + this.#key, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: signal ?? AbortSignal.timeout(65000),
      redirect: "error",
    })
    const data = (await res.json()) as Record<string, any>
    if (!res.ok) throw Object.assign(new Error(data.error ?? res.statusText), { status: res.status })
    return data
  }
  emit(e: EventInput) {
    return this.request("events", e)
  }
  outcome(id: number) {
    return this.request("events/" + id)
  }
  claim(id: string, running: number[] = [], capacity = 1, wait = 50, signal?: AbortSignal) {
    const args = new URLSearchParams({
      claim: id,
      running: running.join(","),
      capacity: String(capacity),
      wait: String(wait),
    })
    return this.request("work?" + args, undefined, signal)
  }
  result(run: number, body: Result) {
    return this.request("runs/" + run + "/result", body)
  }
  answer(card: number, response: { choice: number } | { text: string }) {
    return this.request("cards/" + card + "/answer", response)
  }
}
