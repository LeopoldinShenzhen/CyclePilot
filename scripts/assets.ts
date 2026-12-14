import { cpSync, existsSync, mkdirSync, writeFileSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
const root = join(import.meta.dirname, "..")
for (const part of [
  "protocol/schema.json",
  "plugins/delivery/README.md",
  "skills",
  "docs",
  "README.md",
  "README.en.md",
  "INSTALL.md",
  "SECURITY.md",
  "CONTRIBUTING.md",
  "LICENSE",
  "install.sh",
  "install.ps1",
  "bin/cyclepilot.cmd",
  "plugins/delivery/action.yml",
]) {
  const path = join(root, part)
  if (existsSync(path)) {
    mkdirSync(join(root, "dist"), { recursive: true })
    cpSync(path, join(root, "dist", part), { recursive: true })
  }
}
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
const runtimeCommands = Object.fromEntries(
  Object.entries<string>(manifest.scripts)
    .filter(([name]) => !["typecheck", "build", "format"].includes(name))
    .map(([name, value]) => [name, value.replaceAll(".ts", ".js")]),
)
const { devDependencies, prettier, ...runtime } = manifest
writeFileSync(
  join(root, "dist", "package.json"),
  JSON.stringify(
    { ...runtime, bin: { cyclepilot: "bin/cyclepilot.js" }, scripts: runtimeCommands },
    null,
    2,
  ) + "\n",
)
cpSync(join(root, "examples"), join(root, "dist", "examples"), {
  recursive: true,
  filter: (p) => !p.endsWith(".ts"),
})
const dist = join(root, "dist")
for (const name of readdirSync(dist, { recursive: true, encoding: "utf8" })) {
  if (!name.endsWith(".md") && !name.endsWith("rules.json")) continue
  const file = join(dist, name)
  const source = readFileSync(file, "utf8")
  const adapted = source
    .replace(/\.ts\b/g, ".js")
    .replaceAll("dist/bin/", "bin/")
    .replaceAll("npm run typecheck\n", "")
    .replaceAll("npm run build\n", "")
  writeFileSync(file, adapted)
}
