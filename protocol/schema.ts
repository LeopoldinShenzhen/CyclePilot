import { readFileSync } from "node:fs"
export const schema = JSON.parse(readFileSync(new URL("./schema.json", import.meta.url), "utf8"))
export interface EventInput {
  id: string
  type: string
  subject?: string
  link?: string
  summary?: string
  detail?: string
}
export interface Question {
  title: string
  text: string
  key?: string
  options: string[]
  recommend?: number
  about?: string
}
export interface Receipt {
  ask?: Question[]
  notice?: Array<{ title: string; text: string; key?: string; fyi?: boolean }>
  resolve?: Array<{ card: number; reason: string }>
  later?: Array<{ key: string; at: string; about: string } | { key: string; cancel: true }>
  events?: EventInput[]
}
export interface Result extends Receipt {
  outcome: "done" | "nothing" | "failed" | "cancelled"
  usage?: Partial<Record<"input" | "output" | "cached" | "cost", number>>
  session?: string
  summary?: string
  limitedUntil?: string
  error?: string
  link?: string
}
