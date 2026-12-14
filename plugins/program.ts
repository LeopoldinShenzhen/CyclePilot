import { existsSync, readFileSync } from "node:fs"
import { delimiter, dirname, join, resolve } from "node:path"

/** Locate the executable behind npm's Windows wrapper without passing user text to cmd.exe. */
export function executable(program: string, args: string[]) {
  if (/\.m?js$/i.test(program) && existsSync(program))
    return { program: process.execPath, args: [resolve(program), ...args] }
  if (process.platform === "win32" && /^[\w.-]+$/.test(program)) {
    for (const dir of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
      const exe = resolve(dir, program + ".exe")
      if (existsSync(exe)) return { program: exe, args }
      const wrapper = resolve(dir, program + ".cmd")
      if (!existsSync(wrapper)) continue
      const match = readFileSync(wrapper, "utf8").match(/%dp0%[\\/]([^"\r\n]*?\.(?:js|cjs|mjs|exe))"/i)
      if (match) {
        const file = join(dirname(wrapper), match[1])
        if (!existsSync(file)) continue
        return /\.exe$/i.test(file)
          ? { program: file, args }
          : { program: process.execPath, args: [file, ...args] }
      }
    }
  }
  return { program, args }
}
