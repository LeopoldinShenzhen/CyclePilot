import { spawn, spawnSync } from "node:child_process"
import { openSync, closeSync } from "node:fs"
import { join, resolve } from "node:path"
import { suffix } from "./agents.ts"
import { save } from "./files.ts"

// A private Windows job closes when its last handle (the wrapper process) exits.
// Arguments never enter PowerShell source and the child is created after enrollment.
const windowsWrapper = String.raw`
$ErrorActionPreference="Stop"
$ProgressPreference="SilentlyContinue"
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class CyclePilotJob {
  [DllImport("kernel32.dll")] static extern IntPtr CreateJobObject(IntPtr attr, string name);
  [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr handle,int type,IntPtr data,int length);
  [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr handle,IntPtr process);
  public static void Enter(){
    IntPtr h=CreateJobObject(IntPtr.Zero,null);
    int size=IntPtr.Size==8?144:112;
    IntPtr block=Marshal.AllocHGlobal(size);
    try {
      Marshal.Copy(new byte[size],0,block,size);
      Marshal.WriteInt32(block,16,0x2000);
      if(h==IntPtr.Zero || !SetInformationJobObject(h,9,block,size) ||
         !AssignProcessToJobObject(h,Process.GetCurrentProcess().Handle))
        throw new InvalidOperationException("Cannot create isolated job");
    } finally { Marshal.FreeHGlobal(block); }
  }
}
'@
[CyclePilotJob]::Enter()
& $env:CYCLEPILOT_NODE $env:CYCLEPILOT_SCRIPT $env:CYCLEPILOT_FOLDER $env:CYCLEPILOT_ROOT
exit $LASTEXITCODE
`
export function launch(dir: string, home: string, wrapped = true) {
  const script = join(import.meta.dirname, "runner" + suffix)
  const env = { ...process.env }
  for (const key in env)
    if (/^(?:CYCLEPILOT_|CLAUDE_CODE_|CLAUDECODE$|CODEX_THREAD_ID$)/i.test(key)) delete env[key]
  let argv = [process.execPath, script, dir, home]
  if (process.platform === "win32" && wrapped) {
    Object.assign(env, {
      CYCLEPILOT_NODE: process.execPath,
      CYCLEPILOT_SCRIPT: script,
      CYCLEPILOT_FOLDER: dir,
      CYCLEPILOT_ROOT: home,
    })
    argv = [process.execPath, import.meta.filename, "--supervise"]
  }
  const fd = openSync(join(dir, "supervisor.log"), "a", 0o600)
  // Detach the Node supervisor so restarting the Worker cannot close its job.
  const child = (() => {
    try {
      return spawn(argv[0], argv.slice(1), {
        env,
        windowsHide: true,
        detached: true,
        stdio: ["ignore", fd, fd],
      })
    } finally {
      closeSync(fd)
    }
  })()
  child.once("error", (e) => save(join(dir, "launch-error.json"), { error: e.message }))
  child.unref()
  return child.pid
}

if (
  process.platform === "win32" &&
  process.argv[1] &&
  resolve(process.argv[1]) === import.meta.filename &&
  process.argv[2] === "--supervise"
) {
  // Windows PowerShell requires CREATE_NO_WINDOW instead of DETACHED_PROCESS.
  const result = spawnSync(
    "powershell.exe",
    [
      "-NoLogo",
      "-NonInteractive",
      "-NoProfile",
      "-WindowStyle",
      "Hidden",
      "-EncodedCommand",
      Buffer.from(windowsWrapper, "utf16le").toString("base64"),
    ],
    { windowsHide: true, stdio: "inherit" },
  )
  if (result.error) throw result.error
  process.exitCode = result.status ?? 1
}
