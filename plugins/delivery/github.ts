import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { git, repository, requireValid, sha } from "./project.ts"

const command = promisify(execFile)
export class GitHubUnavailable extends Error {}
export type Api = {
  call(path: string, method?: string, data?: object): Promise<any>
  pages(path: string): Promise<any[]>
  ready(number: number, draft: boolean): Promise<void>
  merge(number: number, head: string, mode: "admin" | "automatic" | "manual"): Promise<void>
  cancelAuto(number: number): Promise<void>
}

async function gh(args: string[], body?: object) {
  const execution = command("gh", args, {
    env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" },
    encoding: "utf8",
    windowsHide: true,
    timeout: 90000,
    maxBuffer: 32 * 1024 * 1024,
  })
  execution.child.stdin?.on("error", () => {}).end(body ? JSON.stringify(body) : "")
  try {
    return (await execution).stdout
  } catch (error: any) {
    const message = String(error.stderr || error.message).slice(0, 500)
    if (/^HTTP\/\S+ 304\b/.test(String(error.stdout))) return String(error.stdout)
    if (
      /HTTP (?:5\d\d|429)|rate limit|timed? ?out|network|connection|unavailable|could not resolve|GraphQL:.*(?:internal|service|server|timed out|transient|retry|later)/i.test(
        message,
      )
    )
      throw new GitHubUnavailable(message)
    throw new Error(message)
  }
}

export function github(name: string, cache?: string): Api {
  const repo = repository(name)
  async function call(path: string, method = "GET", data?: object): Promise<any> {
    const url = "repos/" + repo + "/" + path
    const args = ["api", url, "--method", method, "-H", "Accept: application/vnd.github+json"]
    if (data) args.push("--input", "-")
    const file =
      method === "GET" && cache ? join(cache, createHash("sha256").update(url).digest("hex") + ".json") : null
    let old: any
    if (file) {
      args.push("--include")
      try {
        old = JSON.parse(readFileSync(file, "utf8"))
        if (/^(W\/)?"[^"\r\n]+"$/.test(old.etag)) args.push("-H", "If-None-Match: " + old.etag)
      } catch {}
    }
    let body = await gh(args, data)
    let tag = ""
    if (file && body.startsWith("HTTP/")) {
      const header = body.split(/\r?\n\r?\n/, 1)[0]
      if (/^HTTP\/\S+ 304/.test(header) && old) return old.value
      tag = header.match(/^etag:\s*(.+)$/im)?.[1]?.trim() ?? ""
      body = body.slice(header.length).trimStart()
    }
    const value = body.trim() ? JSON.parse(body) : null
    if (file && tag && cache) {
      mkdirSync(cache, { recursive: true, mode: 0o700 })
      const temp = file + "." + process.pid
      writeFileSync(temp, JSON.stringify({ etag: tag, value }), { mode: 0o600 })
      renameSync(temp, file)
    }
    return value
  }
  const prArgs = (number: number) => [String(number), "--repo", repo]
  return {
    call,
    async pages(path) {
      const result: any[] = []
      for (let page = 1; page <= 100; page++) {
        const chunk = await call(path + (path.includes("?") ? "&" : "?") + "per_page=100&page=" + page)
        requireValid(Array.isArray(chunk), "GitHub 列表响应异常")
        result.push(...chunk)
        if (chunk.length < 100) return result
      }
      throw new Error("GitHub 列表过大")
    },
    async ready(number, draft) {
      await gh(["pr", "ready", ...prArgs(number), ...(draft ? ["--undo"] : [])])
    },
    async merge(number, head, mode) {
      if (mode === "manual") {
        const res = await call("pulls/" + number + "/merge", "PUT", {
          sha: sha(head),
          merge_method: "squash",
        })
        requireValid(res?.merged, "GitHub 未合并此 PR")
      } else {
        await gh([
          "pr",
          "merge",
          ...prArgs(number),
          "--squash",
          "--match-head-commit",
          sha(head),
          mode === "admin" ? "--admin" : "--auto",
        ])
      }
    },
    async cancelAuto(number) {
      await gh(["pr", "merge", ...prArgs(number), "--disable-auto"])
    },
  }
}

// Work with remote objects only. The untrusted tree never becomes the working directory.
export function fetchObjects(folder: string, repo: string, number: number) {
  requireValid(Number.isSafeInteger(number) && number > 0, "PR 编号错误")
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  git(folder, "init", "--bare", "--quiet", "--template=")
  git(
    folder,
    "-c",
    "credential.helper=",
    "-c",
    "credential.helper=!gh auth git-credential",
    "fetch",
    "--quiet",
    "--no-tags",
    "--no-recurse-submodules",
    "https://github.com/" + repository(repo) + ".git",
    "+refs/heads/main:refs/remotes/origin/main",
    "+refs/pull/" + number + "/head:refs/remotes/origin/pr",
  )
  return {
    base: sha(git(folder, "rev-parse", "refs/remotes/origin/main")),
    head: sha(git(folder, "rev-parse", "refs/remotes/origin/pr")),
  }
}

export async function readShared(spec: string) {
  const [name, path] = spec.split(":")
  requireValid(path && !path.includes("..") && /^[a-zA-Z0-9_./-]+$/.test(path), "策略路径无效")
  const entry = await github(name).call("contents/" + path + "?ref=main")
  requireValid(entry.type === "file" && entry.encoding === "base64", "读取审批策略失败")
  return JSON.parse(Buffer.from(entry.content, "base64").toString("utf8"))
}
