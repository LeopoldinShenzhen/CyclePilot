export interface Card {
  id: number
  version: number
  ref?: string | null
  kind: "ask" | "notice"
  state: string
  fyi?: boolean
  rule?: string
  lane?: string
  title: string
  text: string
  options?: string[]
  recommend?: number
  link?: string | null
  result?: string | null
  answer?: string | null
  choice?: number | null
}
export interface Hub {
  nextCard(wait?: number): Promise<{ card: Card | null }>
  delivered(id: number, version: number, ref: string): Promise<unknown>
  failed(id: number, version: number, error: string): Promise<unknown>
  answer(id: number, data: { by: string; ref: string; choice?: number; text?: string }): Promise<unknown>
}
export interface ChannelContext {
  hub: Hub
  options: Record<string, any>
  signal: AbortSignal
  log: (message: string) => void
}

export function source(card: Card) {
  return card.rule && card.title !== card.rule ? "来源：" + card.rule : ""
}

export function renderText(card: Card) {
  const choices = card.state === "open" ? card.options?.map((v, i) => i + 1 + ". " + v).join("\n") : ""
  return [[card.title, source(card)].filter(Boolean).join("\n"), card.text, choices, card.answer, card.result]
    .filter(Boolean)
    .join("\n\n")
}

// Do not report a failed send when the delivery itself succeeded but the hub was unreachable.
export async function consume(
  { hub, signal, log }: ChannelContext,
  publish: (card: Card) => Promise<string>,
) {
  while (!signal.aborted) {
    const { card } = await hub.nextCard(50)
    if (!card) continue
    let ref: string
    try {
      ref = await publish(card)
    } catch (error) {
      if (signal.aborted) return
      const reason = String(error).slice(0, 350)
      log("卡片 #" + card.id + " 发送失败 · " + reason)
      await hub.failed(card.id, card.version, reason)
      continue
    }
    await hub.delivered(card.id, card.version, ref)
  }
}
