import { appendFileSync } from "node:fs"
import { resolve } from "node:path"
import { ancestor, git, liveRelease, readMainSettings, releaseRequired, sha } from "./project.ts"

export async function scope(root: string, target: string, allowTest = false) {
  const main = sha(git(root, "rev-parse", "refs/remotes/origin/main"))
  if (!ancestor(root, sha(target), main)) throw new Error("目标提交不在 main 历史中")
  const project = readMainSettings(root, allowTest, main)
  const live = await liveRelease(project)
  let needsRelease = true
  if (live) {
    try {
      const version = sha(git(root, "rev-parse", "--verify", live.sha + "^{commit}"))
      if (ancestor(root, target, version) && ancestor(root, version, main)) needsRelease = false
      else needsRelease = releaseRequired(root, version, target, project.internal)
    } catch {
      // An unknown live version must never suppress a deployment.
    }
  }
  return { release: needsRelease, superseded: releaseRequired(root, target, main, project.internal) }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const result = await scope(
    process.cwd(),
    process.env.INPUT_TARGET || process.env.GITHUB_SHA || "",
    process.env.INPUT_TEST_LOCAL_HEALTH === "true",
  )
  const output = Object.entries(result)
    .map(([key, value]) => key + "=" + value + "\n")
    .join("")
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, output)
  else process.stdout.write(output)
}
