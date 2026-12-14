import { execFileSync } from "node:child_process"
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { HOME, ROOT, CONFIG, privateDir, confirm, readJson, isRunning } from "./local.ts"
import { installService, serviceActive, removeService } from "../host/service.ts"

const app = join(HOME, "app")
function executable(base = app) {
  const native = join(base, "bin", "cyclepilot.ts")
  return existsSync(native) ? native : join(base, "bin", "cyclepilot.js")
}
const record = ".cyclepilot-install.json"
const binLink = join(homedir(), ".local", "bin", "cyclepilot")
function managed() {
  if (
    !existsSync(join(app, record)) ||
    lstatSync(app).isSymbolicLink() ||
    readJson(join(app, "package.json")).name !== "cyclepilot" ||
    readJson(join(app, record)).managed !== "CyclePilot"
  )
    throw new Error("此目录没有 CyclePilot 安装记录，保留现有文件。请在源代码目录运行安装脚本")
  return readJson(join(app, record))
}
function git(args: string[]) {
  execFileSync("git", args, { stdio: "inherit", windowsHide: true })
}
function checkout(source: string, to: string) {
  if (existsSync(source) && existsSync(join(source, "package.json"))) {
    const root = realpathSync(source)
    if (realpathSync(HOME) === root) throw new Error("安装目录不能是源代码目录")
    const files = [
      "package.json",
      "package-lock.json",
      "tsconfig.json",
      "bin",
      "cli",
      "host",
      "kernel",
      "plugins",
      "protocol",
      "worker",
      "skills",
      "examples",
      "docs",
      "scripts",
      "tests",
      "sim",
      "INSTALL.md",
      "SECURITY.md",
      "CONTRIBUTING.md",
      "README.md",
      "README.en.md",
      "INSTALL.md",
      "SECURITY.md",
      "CONTRIBUTING.md",
      "LICENSE",
      "install.ps1",
      "install.sh",
    ]
    for (const name of files) {
      const file = join(root, name)
      if (existsSync(file))
        cpSync(file, join(to, name), {
          recursive: true,
          filter: (path) =>
            !lstatSync(path).isSymbolicLink() &&
            path !== HOME &&
            ![".git", "node_modules"].includes(basename(path)),
        })
    }
  } else {
    const official =
      /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)LeopoldinShenzhen\/CyclePilot(?:\.git)?\/?$/i
    const args = ["clone", "--depth", "1"]
    if (official.test(source)) {
      const list = execFileSync("git", ["ls-remote", "--tags", "--refs", source, "v*"], {
        encoding: "utf8",
        windowsHide: true,
      })
      const tags = [...list.matchAll(/refs\/tags\/(v\d+\.\d+\.\d+)\s*$/gm)].map((m) => m[1])
      const latest = tags.sort((a, b) => b.localeCompare(a, "en", { numeric: true }))[0]
      if (latest) args.push("--branch", latest)
    }
    git([...args, "--", source, to])
  }
  if (readJson(join(to, "package.json")).name !== "cyclepilot" || !existsSync(executable(to)))
    throw new Error("安装来源不包含 CyclePilot")
}
function deploy(source: string) {
  privateDir(HOME)
  if (existsSync(app)) managed()
  const stage = mkdtempSync(join(HOME, "install-"))
  const release = join(stage, "release")
  const previous = join(stage, "previous")
  try {
    checkout(source, release)
    const entry = executable(release)
    chmodSync(entry, 0o755)
    execFileSync(process.execPath, [entry, "--version"], { windowsHide: true })
    const data = { managed: "CyclePilot", source: existsSync(source) ? resolve(source) : source }
    writeFileSync(join(release, record), JSON.stringify(data) + "\n", { mode: 0o600, flag: "wx" })
    if (existsSync(app)) renameSync(app, previous)
    try {
      renameSync(release, app)
    } catch (error) {
      if (existsSync(previous)) renameSync(previous, app)
      throw error
    }
  } finally {
    if (existsSync(app) || !existsSync(previous)) rmSync(stage, { force: true, recursive: true })
  }
}

function link(target: string, path: string, remove = false) {
  if (lstatSync(path, { throwIfNoEntry: false })) {
    if (
      remove &&
      lstatSync(path).isSymbolicLink() &&
      existsSync(path) &&
      realpathSync(path) === realpathSync(target)
    )
      rmSync(path)
    return
  }
  if (!remove && existsSync(target)) {
    privateParent(path)
    symlinkSync(target, path, process.platform === "win32" ? "junction" : undefined)
  }
}
function privateParent(path: string) {
  if (!existsSync(dirname(path))) privateDir(dirname(path))
}
function links(remove = false) {
  if (process.env.CYCLEPILOT_HOME) return
  if (process.platform !== "win32") link(executable(), binLink, remove)
  for (const client of [".codex", ".claude"]) {
    if (existsSync(join(homedir(), client))) {
      const skill = join(app, "skills", "cyclepilot")
      if (existsSync(skill)) link(skill, join(homedir(), client, "skills", "cyclepilot"), remove)
    }
  }
}
export function update() {
  const { source } = managed()
  if (!source || (existsSync(source) && realpathSync(source) === realpathSync(app)))
    throw new Error("请设置独立的安装来源")
  const active = serviceActive(HOME)
  deploy(source)
  if (active) installService(HOME, executable())
  console.log("CyclePilot 更新完成" + (!active && isRunning() ? "。请手动重启 cyclepilot up" : ""))
}

export function addPlugin(url: string) {
  const name = basename(url.replace(/[\\/]+$/, ""))
    .replace(/\.git$/i, "")
    .toLowerCase()
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error("插件仓库名只能包含字母、数字和连字符")
  const base = join(HOME, "plugins")
  const target = join(base, name)
  if (existsSync(target)) throw new Error("插件已存在 " + name)
  privateDir(base)
  git(["clone", "--depth", "1", "--", url, target])
  if (
    !["agent", "source", "channel"].some((kind) =>
      [".ts", ".js"].some((ext) => existsSync(join(target, kind + ext))),
    )
  )
    throw new Error("已下载，但未在仓库根目录找到插件入口")
  console.log("插件已安装 " + target + "。重启后可在规则中使用。")
}

export async function uninstall(yes: boolean) {
  managed()
  if (!yes && !(await confirm("将删除 CyclePilot 程序和服务，保留配置、密钥及运行历史。继续？"))) return
  if (!serviceActive(HOME) && isRunning()) throw new Error("请先停止前台 cyclepilot up，再执行卸载")
  removeService(HOME)
  links(true)
  if (process.platform === "win32" && !process.env.CYCLEPILOT_HOME) {
    const bin = join(app, "bin").replaceAll("'", "''")
    execFileSync(
      "powershell.exe",
      [
        "-NonInteractive",
        "-NoProfile",
        "-Command",
        "$p=[Environment]::GetEnvironmentVariable('Path','User'); if ($p) { $new=($p -split ';' | Where-Object { $_ -ne '" +
          bin +
          "' }) -join ';'; if ($new -ne $p) {[Environment]::SetEnvironmentVariable('Path',$new,'User')} }",
      ],
      { windowsHide: true },
    )
  }
  if (dirname(realpathSync(app)) !== realpathSync(HOME)) throw new Error("拒绝移除安装目录外的文件")
  rmSync(app, { recursive: true })
  console.log("已卸载 CyclePilot。数据仍在 " + HOME)
}

export function install(argv: string[]) {
  if (Number(process.versions.node.split(".")[0]) < 24) throw new Error("请使用 Node.js 24 或更新版本")
  const source = existsSync(app) ? managed().source : process.env.CYCLEPILOT_REPO || ROOT
  deploy(source)
  links()
  const command =
    argv[0] === "join"
      ? argv
      : existsSync(CONFIG)
        ? argv.includes("--no-service")
          ? []
          : ["service", "install"]
        : ["init", ...argv]
  if (command.length)
    execFileSync(process.execPath, ["--disable-warning=ExperimentalWarning", executable(), ...command], {
      stdio: "inherit",
      windowsHide: true,
    })
  console.log(
    "CyclePilot 已安装。命令入口 " +
      (process.platform === "win32" ? join(app, "bin", "cyclepilot.cmd") : executable()),
  )
}
if (import.meta.main) {
  try {
    install(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
