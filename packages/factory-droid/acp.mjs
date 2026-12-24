import { spawn } from "node:child_process"
import { lstatSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { createInterface } from "node:readline"
import { fileURLToPath } from "node:url"
import { createHash, randomUUID } from "node:crypto"
import { acquireSessionLease, forgetSession, pruneSessions, recordSession, removeSessionDir } from "./checkpoint.mjs"
import { receiveToolCalls } from "./mailbox.mjs"
import { childEnv, droidCommand, factoryHome, hookCommand, processAlive, runtimeHome } from "./platform.mjs"

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url)))
const clientInfo = { name: pkg.name, version: pkg.version }
const mcpScript = fileURLToPath(new URL("./mcp-server.mjs", import.meta.url))
const closing = new Map()
const children = new Map()
const activeSlugs = new Set()
let swept = false

// A client can spend ten minutes in the foreground before sending a job ID.
// Give the return request some slack and retire the relay before Droid can
// time out its own MCP request and continue without the client's result.
const maxToolTime = 30 * 60_000
const returnGrace = 60_000
export function toolWait(calls) {
  let longest = 10 * 60_000
  for (const { tool } of calls) {
    const timeout = tool.input.timeout
    if (Number.isSafeInteger(timeout)) longest = Math.max(longest, timeout)
  }
  return Math.min(longest, maxToolTime) + returnGrace
}

function cleanupChildren() {
  for (const [child, { cwd, releaseLease }] of children) {
    try { child.kill("SIGKILL") } catch {}
    try { rmSync(cwd, { recursive: true, force: true }) } catch {}
    try { releaseLease?.() } catch {}
  }
}

export function workspaceReleased(dir) {
  return closing.get(join(tmpdir(), dir)) ?? Promise.resolve()
}

export function failure(status, message) {
  return Object.assign(new Error(message), { status })
}

// ACP select options may group their values under display headings.
export function configOption(options, category) {
  const selectable = (options ?? []).filter(o => o?.id && (!o.type || o.type === "select"))
  return selectable.find(o => o.category === category) ?? selectable.find(o => o.id === category)
}

export function optionValues(option) {
  return (option?.options ?? []).flatMap(item => {
    if (!item || item.disabled) return []
    if (Array.isArray(item.options)) return optionValues(item)
    return typeof item.value === "string" && item.value ? [item] : []
  })
}

// Hash the key or a local credential generation together with the effective
// runtime HOME so checkpoints and caches stay partitioned across HOME changes.
export function accountScope(key) {
  const apiKey = key || process.env.FACTORY_API_KEY
  const home = apiKey ? runtimeHome(key) : factoryHome()
  let identity = apiKey
  if (!apiKey) {
    const stamps = []
    for (const name of ["auth.v2.loginkeychain", "auth.v2.keyring", "auth.v2.file"]) {
      try {
        const st = statSync(join(home, ".factory", name))
        if (st.isFile()) stamps.push([name, st.ino, st.size, st.ctimeMs, st.mtimeMs])
      } catch {}
    }
    if (!stamps.length) return undefined
    identity = stamps
  }
  return createHash("sha256").update(JSON.stringify([home, identity])).digest("hex")
}

const WORKSPACE_DIR = /^magpie-factory-droid-[a-zA-Z0-9_-]{6}$/
const PROBE_DIR = /^magpie-droid-probe-[a-zA-Z0-9_-]{6}$/
const SERVER_ID = /^mp[0-9a-f]{8}$/

function validOwner(owner, isProbe) {
  if (!owner || typeof owner !== "object" || Array.isArray(owner)) return false
  if (!Number.isSafeInteger(owner.host) || owner.host <= 0) return false
  if (owner.child !== undefined && (!Number.isSafeInteger(owner.child) || owner.child <= 0)) return false
  if (isProbe) return owner.kind === "factory-droid-probe"
  return owner.kind === "factory-droid-workspace" || (owner.kind === undefined && typeof owner.server === "string" && SERVER_ID.test(owner.server))
}

// Sweep only directories that prove ownership via a valid non-symlink owner.json
// belonging to dead host and child PIDs. Unknown directories are never touched.
export function sweepStaleWorkspaces(root = tmpdir()) {
  let removed = 0
  let entries
  try { entries = readdirSync(root) } catch { return 0 }
  for (const name of entries) {
    const isWorkspace = WORKSPACE_DIR.test(name)
    const isProbe = !isWorkspace && PROBE_DIR.test(name)
    if (!isWorkspace && !isProbe) continue
    const dir = join(root, name)
    if (closing.has(dir) || [...children.values()].some(entry => entry.cwd === dir)) continue
    try {
      const st = lstatSync(dir, { throwIfNoEntry: false })
      if (!st || st.isSymbolicLink() || !st.isDirectory()) continue
      const ownerPath = join(dir, "owner.json")
      const ownerStat = lstatSync(ownerPath, { throwIfNoEntry: false })
      if (!ownerStat || ownerStat.isSymbolicLink() || !ownerStat.isFile()) continue
      const owner = JSON.parse(readFileSync(ownerPath, "utf8"))
      if (!validOwner(owner, isProbe)) continue
      if (owner.host === process.pid || processAlive(owner.host)) continue
      if (owner.child !== undefined && processAlive(owner.child)) continue
      rmSync(dir, { recursive: true, force: true })
      removed++
    } catch {}
  }
  return removed
}

function restoreDirectory(cwd, server) {
  try { mkdirSync(cwd, { mode: 0o700 }); return } catch (error) {
    if (error.code !== "EEXIST") throw error
  }
  const owner = JSON.parse(readFileSync(join(cwd, "owner.json"), "utf8"))
  if (!validOwner(owner, false) || owner.server !== server || processAlive(owner.host) || (owner.child !== undefined && processAlive(owner.child))) {
    throw failure(409, "Droid workspace is still in use.")
  }
  // A crashed host left a private mailbox behind. Start the resumed server
  // with an empty directory so it cannot deliver an old tool invocation.
  const orphan = cwd + "." + randomUUID()
  renameSync(cwd, orphan)
  try { mkdirSync(cwd, { mode: 0o700 }) } finally { rmSync(orphan, { recursive: true, force: true }) }
}

// The longest qualified form is mcp__mp12345678__<name> (64 bytes total).
// Reserve client names first so a short name can never shadow an alias.
function relayTools(tools) {
  const originals = new Map()
  const reserved = new Set(tools.map(t => t.name))
  const manifest = tools.map(tool => {
    if (/^[a-zA-Z0-9_-]{1,47}$/.test(tool.name)) return tool
    const short = "tool_" + createHash("sha256").update(tool.name).digest("hex").slice(0, 24)
    let name = short, n = 0
    while (reserved.has(name)) name = short + "_" + ++n
    reserved.add(name)
    originals.set(name, tool.name)
    return { ...tool, name, description: "Client tool " + JSON.stringify(tool.name) + ". " + tool.description }
  })
  return { manifest, originals }
}

function retryAfterSeconds(data) {
  if (!data || typeof data !== "object") return undefined
  const raw = data.retryAfter ?? data.retry_after
  if (Number.isFinite(Number(raw)) && Number(raw) > 0) return Math.ceil(Number(raw))
  const reset = typeof data.resetAt === "string" ? Date.parse(data.resetAt)
    : Number.isFinite(Number(data.resetAt)) ? Number(data.resetAt) : NaN
  if (Number.isFinite(reset) && reset > Date.now()) return Math.max(1, Math.ceil((reset - Date.now()) / 1000))
}

function rpcFailure(err, key) {
  const detail = typeof err.data?.details === "string" ? err.data.details : err.message
  const message = typeof detail === "string" && detail ? detail : "Droid ACP request failed"
  const reported = Number(err.data?.status ?? err.data?.statusCode ?? err.data?.httpStatus ?? err.code)
  const reason = [err.data?.code, err.data?.type, err.message, detail].filter(s => typeof s === "string").join(" ")
  const status = [400, 401, 403, 429, 503, 504].includes(reported) ? reported
    : err.code === -32602 ? 400
    : /\b(rate[_ -]?limit(?:ed|_error|_exceeded)?|too many requests|HTTP 429)\b/i.test(reason) ? 429
    : /\b(forbidden|permission_denied|HTTP 403)\b/i.test(reason) ? 403
    : err.code === -32000 ? 401 : 502
  const retryAfter = status === 429 ? retryAfterSeconds(err.data) : undefined
  return Object.assign(failure(status, (key ? message.replaceAll(key, "[redacted]") : message).slice(0, 2000)),
    { rpcCode: err.code, ...(retryAfter ? { retryAfter } : {}) })
}

// Keep a bounded partial line for split diagnostics. Only a recognized
// category can reach the client, and an explicit HTTP status wins.
function readDiagnostics(stderr) {
  let partial = "", diagnostic, explicit = false
  function inspect(line) {
    if (explicit) return
    const status = /\bHTTP (403|429)\b/i.exec(line)?.[1]
    if (status) explicit = true
    else if (diagnostic) return
    if (status === "403") diagnostic = failure(403, "Droid reported a permission error.")
    else if (status === "429" || /too many requests/i.test(line)) diagnostic = failure(429, "Droid reported a rate limit.")
    else if (/unknown tool identifier/i.test(line)) diagnostic = failure(502, "Droid rejected the selected tools. Check the CLI version and MCP configuration.")
  }
  stderr.setEncoding("utf8")
  stderr.on("data", chunk => {
    if (explicit) return
    const lines = (partial + chunk).split(/[\r\n]/)
    partial = lines.pop()
    for (const line of lines) inspect(line)
    if (partial.length > 4096) {
      inspect(partial)
      partial = partial.slice(-64)
    }
  })
  return () => { inspect(partial); return diagnostic }
}

export function prepareWorkspace({ signal, tools = [], restore, builtin }) {
  signal?.throwIfAborted()
  if (builtin && !["WebSearch", "GenerateImage"].includes(builtin)) throw failure(400, "Unknown native Droid tool.")
  if (!swept) {
    swept = true
    sweepStaleWorkspaces()
  }
  const { manifest, originals } = relayTools(tools)
  const cwd = restore ? join(tmpdir(), restore.dir) : mkdtempSync(join(tmpdir(), "magpie-factory-droid-"))
  // A running owner can still be using this workspace. Never overwrite it.
  if (restore) restoreDirectory(cwd, restore.server)
  const settings = join(cwd, ".factory", "settings.json")
  const serverName = restore?.server ?? "mp" + randomUUID().slice(0, 8)
  const qualifiedNames = manifest.map(t => serverName + "__" + t.name)
  const bridgeNames = new Set([...qualifiedNames, ...manifest.flatMap(t => [serverName + "___" + t.name, "mcp__" + serverName + "__" + t.name])])
  const server = { command: process.execPath, args: [mcpScript, join(cwd, "tools.json")] }
  const env = process.versions.bun ? { BUN_BE_BUN: "1" } : {}
  try {
    writeFileSync(join(cwd, "owner.json"), JSON.stringify({ kind: "factory-droid-workspace", version: 1, server: serverName, host: process.pid }), { mode: 0o600 })
    mkdirSync(join(cwd, ".factory"))
    // Script-only models need the wrapper even to discover MCP tools. Droid
    // runs PreToolUse again for each nested call. Never grant Script itself
    // an ACP permission or enable it in a chat without client tools.
    const matcher = builtin ? `^(?!${builtin}$|ToolSearch$).*` :
      tools.length ? `^(?!Script$|ToolSearch$|${serverName}__|mcp__${serverName}__).*` : "*"
    const deny = tools.length && !builtin
      ? "echo Droid host tools are disabled. Use ToolSearch to find the client MCP tools. In Script call them through tools.mcp. Keep hooks enabled. 1>&2 && exit 2"
      : "exit 2"
    const guards = [{ matcher, hooks: [{ type: "command", command: deny, onFailure: "block" }] }]
    if (builtin === "GenerateImage") {
      const script = fileURLToPath(new URL("./image-guard.mjs", import.meta.url))
      const command = hookCommand(script, join(cwd, "references.json"))
      guards.push({ matcher: "GenerateImage", hooks: [{ type: "command", command, onFailure: "block" }] })
    }
    writeFileSync(settings, JSON.stringify({
      blockOnMcpLoad: true,
      sessionDefaultSettings: { interactionMode: "auto", autonomyLevel: "off" },
      // Tool execution stays with the caller unless a dedicated native tool was selected.
      hooks: { hooksDisabled: false, PreToolUse: guards },
    }))
    if (tools.length) {
      writeFileSync(join(cwd, "tools.json"), JSON.stringify(manifest))
      // Droid reads the tool timeout from the project registration, even
      // when session/new also supplies this server through ACP.
      writeFileSync(join(cwd, ".factory", "mcp.json"), JSON.stringify({
        mcpServers: { [serverName]: { type: "stdio", ...server, env, timeout: maxToolTime + 2 * returnGrace } },
      }))
    }
    const allowed = builtin ?? (tools.length ? "ToolSearch,MCP:" + serverName : "ToolSearch")
    const mcpServers = tools.length ? [{ name: serverName, ...server, env: Object.entries(env).map(([name, value]) => ({ name, value })) }] : []
    return { cwd, settings, allowed, serverName, qualifiedNames, bridgeNames, originals, mcpServers, builtin, restore }
  } catch (error) {
    rmSync(cwd, { recursive: true, force: true })
    throw error
  }
}

export function connect(options) {
  return startDroid(prepareWorkspace(options), options)
}

export function startDroid(workspace, options = {}) {
  const { cwd, settings, serverName, allowed } = workspace
  const { key, signal } = options
  const home = runtimeHome(key)
  let child, releaseLease
  try {
    signal?.throwIfAborted()
    const [bin, args] = droidCommand(["exec", "--output-format", "acp", "--settings", settings, "--only-tools", allowed])
    child = spawn(bin, args, {
      cwd, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, windowsVerbatimArguments: args[0] === "/d",
      env: childEnv(key, home),
    })
    if (child.pid) {
      writeFileSync(join(cwd, "owner.json"), JSON.stringify({ kind: "factory-droid-workspace", version: 1, server: serverName, host: process.pid, child: child.pid }), { mode: 0o600 })
      releaseLease = acquireSessionLease(home, basename(cwd), child.pid)
    }
  } catch (error) {
    releaseLease?.()
    child?.kill()
    rmSync(cwd, { recursive: true, force: true })
    throw error
  }
  if (!children.size) process.once("exit", cleanupChildren)
  children.set(child, { cwd, releaseLease })
  return jsonRpcTransport(child, { ...workspace, home, releaseLease }, options)
}

function jsonRpcTransport(child, workspace, { key, signal, onUpdate = () => {}, onCall }) {
  const { cwd, home, releaseLease, serverName, qualifiedNames, bridgeNames, originals, mcpServers, builtin, restore } = workspace
  const pending = new Map()
  let ended, sessionId, supportsClose, released, waitingForTools = false, nextId = 0
  let mailbox, sessionSlug, keepSession = !!restore
  const write = (message) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n")
  const settle = (id, err, result) => {
    const { resolve, reject, timer } = pending.get(id)
    pending.delete(id)
    clearTimeout(timer)
    if (err) reject(err)
    else resolve(result)
  }
  const abort = () => close(signal.reason)
  function close(reason = new Error("Droid connection closed")) {
    if (ended) return
    ended = reason
    closing.set(cwd, new Promise(resolve => { released = resolve }))
    mailbox?.close()
    signal?.removeEventListener("abort", abort)
    const interrupt = [...pending.values()].some(p => p.method === "session/prompt")
    for (const id of pending.keys()) settle(id, reason)
    if (!child.stdin.destroyed && child.stdin.writable) {
      try {
        if (sessionId && interrupt) write({ method: "session/cancel", params: { sessionId } })
        if (sessionId && supportsClose) write({ method: "session/close", id: ++nextId, params: { sessionId } })
      } catch {}
      try { child.stdin.end() } catch { child.stdin.destroy() }
    }
    if (child.exitCode === null && child.signalCode === null) {
      const kill = setTimeout(() => child.kill("SIGKILL"), 1000)
      kill.unref()
      child.once("close", () => clearTimeout(kill))
    }
  }
  signal?.addEventListener("abort", abort, { once: true })
  const diagnostic = readDiagnostics(child.stderr)
  child.on("error", (err) => close(failure(503, err.code === "ENOENT" ? "Droid CLI not found. Install droid or set FACTORY_DROID_BIN." : err.message)))
  child.stdin.on("error", (err) => close(err))
  child.once("close", (code) => {
    close(diagnostic() ?? failure(502, `Droid exited before completing the ACP request (exit ${code}).`))
    try { rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }) } catch {}
    if (sessionSlug) {
      activeSlugs.delete(sessionSlug)
      if (!keepSession) {
        if (removeSessionDir(home, sessionSlug) !== "kept") forgetSession(home, sessionSlug)
      } else recordSession(home, sessionSlug)
    }
    releaseLease?.()
    pruneSessions({ activeSlugs })
    children.delete(child)
    if (!children.size) process.removeListener("exit", cleanupChildren)
    closing.delete(cwd)
    released()
  })
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  lines.on("line", (line) => {
    if (ended || !line.trim()) return
    // Droid may print a notice on stdout. Only its JSON-RPC lines are the protocol.
    let msg
    try { msg = JSON.parse(line) } catch { return }
    if (!msg || typeof msg !== "object") return
    try {
      if (msg.method && msg.id != null) {
        if (msg.method === "session/request_permission") {
          const params = msg.params
          const allow = params?.sessionId === sessionId && (bridgeNames.has(params.toolCall?.name) || builtin && params.toolCall?.name === builtin)
            && params.options?.find(option => option.kind === "allow_once")
          write({ id: msg.id, result: { outcome: allow ? { outcome: "selected", optionId: allow.optionId } : { outcome: "cancelled" } } })
        }
        else write({ id: msg.id, error: { code: -32601, message: "Unsupported client method" } })
      } else if (msg.method === "session/update" && sessionId && msg.params?.sessionId === sessionId) {
        if (typeof msg.params.update?.sessionUpdate !== "string") return
        // Output means Droid is still working, so a prompt's timeout starts again. A prompt
        // that waits for the client's tool results has no timer, and gets none.
        for (const p of pending.values()) if (p.method === "session/prompt" && p.timer) p.timer = (clearTimeout(p.timer), p.start())
        onUpdate(msg.params.update)
      } else if (pending.has(msg.id)) {
        const err = msg.error
        settle(msg.id, err && rpcFailure(err, key || process.env.FACTORY_API_KEY), msg.result)
      }
    } catch (error) { close(error) }
  })
  function request(method, params, timeout = 30_000) {
    if (ended) return Promise.reject(ended)
    const id = ++nextId
    return new Promise((resolve, reject) => {
      const start = () => setTimeout(() => close(failure(504, `Droid timed out during ${method}.`)), timeout).unref()
      pending.set(id, { method, resolve, reject, start, timer: method === "session/prompt" && waitingForTools ? undefined : start() })
      try { write({ id, method, params }) } catch (error) { close(error) }
    })
  }
  return {
    close, request, serverName, qualifiedNames, bridgeNames, cwd, home,
    preserveSession(keep = true) { keepSession = !!keep },
    waitForTools(wait) {
      if (waitingForTools === wait) return
      waitingForTools = wait
      for (const p of pending.values()) {
        if (p.method !== "session/prompt") continue
        clearTimeout(p.timer)
        p.timer = wait ? undefined : p.start()
      }
    },
    get ended() { return !!ended },
    async initialize() {
      const result = await request("initialize", { protocolVersion: 1, clientInfo, clientCapabilities: {} })
      if (result?.protocolVersion !== 1) throw failure(502, "Droid does not support ACP version 1.")
      supportsClose = !!result.agentCapabilities?.sessionCapabilities?.close
      return result.agentCapabilities || {}
    },
    async newSession() {
      if (mcpServers.length) mailbox = receiveToolCalls(cwd, (id, call) =>
        onCall(id, { ...call, name: originals.get(call.name) ?? call.name }), close)
      try {
        sessionSlug = realpathSync(cwd).replace(/[\\/:]/g, "-")
        activeSlugs.add(sessionSlug)
      } catch {}
      const session = restore
        ? await request("session/resume", { cwd, mcpServers, sessionId: restore.id })
        : await request("session/new", { cwd, mcpServers })
      sessionId = restore?.id ?? session?.sessionId
      if (!sessionId) throw failure(502, "Droid returned no ACP session ID.")
      return { ...session, sessionId }
    },
  }
}
