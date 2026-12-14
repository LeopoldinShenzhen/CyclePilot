import { mkdir, writeFile, rename } from "node:fs/promises"
import { join, isAbsolute } from "node:path"
import { randomUUID } from "node:crypto"

type Card = {
  id: number
  version: number
  title: string
  text?: string
  options?: string[]
  state: string
  answer?: string
  result?: string
}
type Channel = {
  signal: AbortSignal
  options: { directory?: string }
  log: (line: string) => void
  hub: {
    nextCard(wait: number): Promise<{ card: Card | null }>
    failed(id: number, version: number, reason: string): Promise<unknown>
    delivered(id: number, version: number, ref: string): Promise<unknown>
  }
}
export default async function localFiles({ signal, hub, options, log }: Channel) {
  const dir = options.directory
  if (!dir || !isAbsolute(dir)) throw Error("请设置卡片目录的绝对路径 directory")
  await mkdir(dir, { recursive: true, mode: 0o700 })
  while (!signal.aborted) {
    const { card } = await hub.nextCard(50)
    if (!card) continue
    const { id, version, title, text, state, options, answer, result } = card
    const ref = "card-" + id + ".json"
    const temp = join(dir, ref + "." + randomUUID() + ".tmp")
    try {
      // No bearer links or channel keys in the human-readable copy.
      const payload = { id, version, title, text, state, options, answer, result }
      await writeFile(temp, JSON.stringify(payload, null, 2) + "\n", { mode: 0o600 })
      await rename(temp, join(dir, ref))
    } catch (e) {
      if (signal.aborted) return
      await hub.failed(id, version, String(e).slice(0, 300))
      continue
    }
    await hub.delivered(id, version, ref)
    log("已更新 " + ref)
  }
}
