// Opt in explicitly with bun packages/factory-droid/test/cli-smoke.mjs.
// Only starts a session and inspects metadata. Never sends session/prompt.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"
import { prepareWorkspace, startDroid } from "../acp.mjs"
import { childEnv, droidCommand, hookCommand } from "../platform.mjs"

const tools = [{ name: "smoke", description: "Check tool discovery", inputSchema: { type: "object", properties: {} } }]
const workspace = prepareWorkspace({ tools })
const { cwd, settings, serverName, mcpServers } = workspace
let rpc
try {
  // Install the hook before spawning ACP, and check its marker before any
  // separate --list-tools process could have run it.
  const marker = join(cwd, "hook-ran")
  const script = join(cwd, "session start's check.mjs")
  writeFileSync(script, 'import { writeFileSync } from "node:fs"; writeFileSync(process.argv[2], "ok")')
  const config = JSON.parse(readFileSync(settings, "utf8"))
  config.hooks.SessionStart = [{ matcher: "*", hooks: [{ type: "command", command: hookCommand(script, marker) }] }]
  writeFileSync(settings, JSON.stringify(config))

  // Observe only this session's relay processes, without inspecting host commands.
  const log = join(cwd, "relay-pids")
  const relay = join(cwd, "relay.mjs")
  const projectFile = join(cwd, ".factory", "mcp.json")
  const project = JSON.parse(readFileSync(projectFile, "utf8"))
  writeFileSync(log, "")
  writeFileSync(relay, [
    'import { appendFileSync } from "node:fs"',
    "import " + JSON.stringify(pathToFileURL(mcpServers[0].args[0]).href),
    "appendFileSync(" + JSON.stringify(log) + ', process.pid + "\\n")',
  ].join("\n"))
  project.mcpServers[serverName].args[0] = relay
  mcpServers[0].args[0] = relay
  writeFileSync(projectFile, JSON.stringify(project))
  if (process.argv.includes("--project-only")) mcpServers.length = 0
  function liveRelays() {
    const pids = readFileSync(log, "utf8").split("\n").filter(Boolean)
    return pids.filter(pid => {
      try { process.kill(Number(pid), 0); return true } catch { return false }
    }).length
  }

  rpc = startDroid(workspace)
  const caps = await rpc.initialize()
  assert.ok(caps._meta?.factory?.modelsList)
  const { models } = await rpc.request("_factory/models/list", {})
  assert.ok(models.length > 0 && models.every(m => typeof m.id === "string"))
  const before = liveRelays()
  const session = await rpc.newSession()
  assert.ok(session.sessionId)
  assert.equal(readFileSync(marker, "utf8"), "ok")
  const after = liveRelays()
  console.log("Active MCP relays after initialize and session/new:", before, after)
  assert.ok(after >= 1 && after <= 2)

  const [bin, args] = droidCommand(["exec", "--settings", settings, "--only-tools", workspace.allowed,
    "--list-tools", "--output-format", "json"])
  const { stdout } = await promisify(execFile)(bin, args, { cwd, env: childEnv(), timeout: 30_000, windowsVerbatimArguments: args[0] === "/d" })
  const allowed = JSON.parse(stdout).filter(t => t.currentlyAllowed).map(t => t.llmId)
  assert.ok(allowed.includes(rpc.qualifiedNames[0]))
  assert.ok(!allowed.some(t => ["Read", "Edit", "Grep", "Glob", "Execute"].includes(t)))
  console.log("Verified ACP session, startup hook and MCP selector. Models listed:", models.length)
} finally {
  if (rpc) rpc.close()
  else rmSync(cwd, { recursive: true, force: true })
}
