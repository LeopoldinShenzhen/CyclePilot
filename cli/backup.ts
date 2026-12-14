import { backup, DatabaseSync } from "node:sqlite"
import {
  existsSync,
  copyFileSync,
  renameSync,
  readFileSync,
  readdirSync,
  statSync,
  mkdtempSync,
  lstatSync,
  rmSync,
} from "node:fs"
import { join, resolve } from "node:path"
import { HOME, privateDir, isRunning, confirm, readJson, RULES } from "./local.ts"

const dbName = "cyclepilot.db"
const files = ["config.json", "master.key", "rules.json", "secrets.env", dbName]
const here = (name: string) => (name === "rules.json" ? RULES : join(HOME, name))
function inspect(dbPath: string) {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    if (
      db.prepare("PRAGMA quick_check").get()?.quick_check !== "ok" ||
      !db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name='journal'").get()
    )
      throw new Error("备份数据库未通过完整性检查")
  } finally {
    db.close()
  }
}
export async function saveBackup(directory?: string) {
  const target = resolve(directory ?? join(HOME, "backups", new Date().toISOString().replace(/:/g, "-")))
  if (!existsSync(here(dbName))) throw new Error("尚无 CyclePilot 数据库，请先运行 cyclepilot up")
  if (existsSync(target) && (lstatSync(target).isSymbolicLink() || readdirSync(target).length))
    throw new Error("备份目录必须为空且不能是链接")
  privateDir(target)
  const db = new DatabaseSync(here(dbName), { readOnly: true })
  try {
    await backup(db, join(target, dbName))
  } finally {
    db.close()
  }
  inspect(join(target, dbName))
  for (const name of files)
    if (name !== dbName && existsSync(here(name))) copyFileSync(here(name), join(target, name))
  console.log("备份已写入 " + target + "，其中包含密钥，请妥善保管。")
}

export async function restoreBackup(source: string, yes: boolean) {
  const src = resolve(source)
  if (isRunning()) throw new Error("请先停止中台，再执行恢复")
  if (src === HOME) throw new Error("备份目录不能与使用中的目录相同")
  for (const n of [dbName, "master.key", "config.json"])
    if (!existsSync(join(src, n))) throw new Error("备份缺少 " + n)
  if (
    !readJson(join(src, "config.json"))?.url ||
    !/^[A-Za-z0-9_-]{43}$/.test(readFileSync(join(src, "master.key"), "utf8").trim())
  )
    throw new Error("备份中的配置或主密钥无效")
  inspect(join(src, dbName))
  if (!yes && !(await confirm("将用备份替换当前数据，是否继续？"))) return
  privateDir(HOME)
  const staged = mkdtempSync(join(HOME, "restore-staging-"))
  const previous = mkdtempSync(join(HOME, "restore-previous-"))
  const present = files.filter((n) => existsSync(join(src, n)))
  for (const name of present) {
    const file = join(src, name)
    if (lstatSync(file).isSymbolicLink() || !statSync(file).isFile()) throw new Error("无效备份文件 " + name)
    copyFileSync(file, join(staged, name))
  }
  inspect(join(staged, dbName))
  const moved: string[] = []
  const installed: string[] = []
  try {
    for (const n of [...files, dbName + "-wal", dbName + "-shm", dbName + "-journal"]) {
      if (existsSync(here(n))) {
        renameSync(here(n), join(previous, n))
        moved.push(n)
      }
    }
    for (const n of present) {
      renameSync(join(staged, n), here(n))
      installed.push(n)
    }
  } catch (error) {
    for (const n of installed) renameSync(here(n), join(staged, n))
    for (const n of moved) renameSync(join(previous, n), here(n))
    throw error
  }
  rmSync(staged, { recursive: true, force: true })
  console.log("恢复完成，原文件位于 " + previous)
}
