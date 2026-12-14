import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { consume, source, type ChannelContext } from "../channel.ts"

const tray = [
  "Add-Type -AssemblyName System.Windows.Forms",
  "Add-Type -AssemblyName System.Drawing",
  "$item = New-Object System.Windows.Forms.NotifyIcon",
  "$item.Icon = [System.Drawing.SystemIcons]::Information",
  "$item.Visible = $true",
  "try { $item.ShowBalloonTip(5000,$env:CYCLEPILOT_TITLE,$env:CYCLEPILOT_TEXT,'Info'); Start-Sleep -Seconds 6 } finally { $item.Dispose() }",
].join("; ")

export default async function desktop(context: ChannelContext) {
  return consume(context, async (card) => {
    if (card.ref) return card.ref
    if (context.options.silent === true) return "silent-" + card.id
    const title = "CyclePilot · " + (card.kind === "ask" ? "有问题需要您决定" : "新通知")
    const message = [card.title, source(card), "运行 cyclepilot status 查看"].filter(Boolean).join("\n")
    const opts = { signal: context.signal, windowsHide: true, timeout: 12000 }
    const run = promisify(execFile)
    try {
      if (process.platform === "win32" && process.env.SESSIONNAME?.toLowerCase() !== "services") {
        await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", tray], {
          ...opts,
          env: { ...process.env, CYCLEPILOT_TITLE: title, CYCLEPILOT_TEXT: message },
        })
      } else if (process.platform === "darwin") {
        await run(
          "osascript",
          [
            "-e",
            "on run argv",
            "-e",
            "display notification (item 2 of argv) with title (item 1 of argv)",
            "-e",
            "end run",
            "--",
            title,
            message,
          ],
          opts,
        )
      } else if (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) {
        await run("notify-send", ["--", title, message], opts)
      }
    } catch {
      throw new Error("桌面通知失败，请检查当前图形会话与系统通知工具")
    }
    return "desktop-" + card.id
  })
}
