import { readFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { resolve } from "node:path"
export const read = (path: string) => JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""))
export function command(argv: string[]) {
  if (!Array.isArray(argv) || !argv.length || argv.some((x) => typeof x !== "string"))
    throw Error("需要程序和参数数组")
  const result = spawnSync(argv[0], argv.slice(1), {
    encoding: "utf8",
    windowsHide: true,
    timeout: 30000,
    maxBuffer: 4 * 1024 * 1024,
  })
  if (result.error || result.status !== 0)
    throw Error("数据来源执行失败 " + argv[0] + " " + (result.error?.message ?? result.status))
  return result.stdout.trim()
}
export function collect(configuration: string) {
  const { sources } = read(configuration)
  if (!Array.isArray(sources) || !sources.length) throw Error("请指定 sources 数组")
  return sources.map((source: any) => {
    const data = source.command
      ? JSON.parse(command(source.command))
      : source.file
        ? read(resolve(source.file))
        : source.sample
    if (data == null) throw Error("请提供 command、file 或 sample")
    return { label: source.label, data }
  })
}
export function respond(summary: string, events: unknown[]) {
  if (!events.length) return "没事可做：" + summary
  const fence = String.fromCharCode(96).repeat(3)
  return summary + "\n" + fence + "cyclepilot\n" + JSON.stringify({ events }) + "\n" + fence
}
