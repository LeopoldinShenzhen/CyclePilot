import { read } from "../runtime.ts"
import { inbox, weekly, snapshot } from "../lark.ts"
import { join } from "node:path"
import { collect } from "../runtime.ts"

if (import.meta.main) {
  const run = process.argv[2] === "--snapshot"
  const source = (run ? process.argv[4] : process.argv[2]) ?? process.env.CYCLEPILOT_BRIEF_SOURCES
  const path = source ?? join(import.meta.dirname, "sources.json")
  const load = () => {
    const config = read(path)
    if (!config.sources) return weekly(config)
    return { sample: !source, sources: collect(path) }
  }
  if (run) console.log(snapshot("brief", read(process.argv[3]), load))
  else console.log(JSON.stringify(load(), null, 2))
}
