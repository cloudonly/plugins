import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { createHash, randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { cacheDirectory, childEnv, clockSkewMs, droidCommand, executableIdentity, runtimeHome, untilAborted } from "./platform.mjs"
import { modelLimits } from "./quota.mjs"
import { accountScope, configOption, connect, failure, optionValues } from "./acp.mjs"

export const baseURL = "http://factory-droid.invalid/v1"
export const npm = "@ai-sdk/anthropic"

const runCLI = promisify(execFile)
const freshFor = 60_000
const keepFor = 24 * 60 * 60_000
const retryAfter = 10_000
const maximumEntries = 32
const fallback = Symbol.for("magpie.fellBack")

function asModels(rows, provisional = false) {
  if (rows[0]?.[0] !== "default") rows = [["default", "Droid default", false, []], ...rows]
  const models = Object.fromEntries(rows.map(([id, name, image, efforts, limit = modelLimits.get(id)]) => [id, {
    name, api: { id, url: baseURL, npm }, ...(limit && { limit: { context: limit.context, output: limit.output } }),
    capabilities: { toolcall: true, attachment: image, reasoning: efforts.length > 0,
      input: { text: true, image }, output: { text: true } },
    variants: Object.fromEntries(efforts.map(effort => [effort, { effort }])),
  }]))
  if (provisional) Object.defineProperty(models, fallback, { value: true })
  return models
}

const positive = value => Number.isSafeInteger(value) && value > 0

function normalize(models, image) {
  if (!Array.isArray(models)) throw failure(502, "Droid returned an invalid model catalog.")
  const rows = models.filter(m => m && !m.disabled && m.id !== "default").map(m => {
    if (typeof m.id !== "string" || !m.id) throw failure(502, "Droid returned a model without an ID.")
    const name = typeof m.displayName === "string" && m.displayName ? m.displayName : m.id
    const efforts = (m.supportedReasoningEfforts ?? []).filter(e => typeof e === "string" && !m.disabledReasoningEfforts?.includes(e))
    const row = [m.id, name, image && !m.noImageSupport, efforts]
    if (positive(m.contextWindow) && positive(m.maxOutputTokens)) row.push({ context: m.contextWindow, output: m.maxOutputTokens })
    return row
  })
  return [["default", "Droid default", image, []], ...rows]
}

// Whether the installed Droid offers GenerateImage. A second Droid process answers.
async function hasImageTool(key, signal) {
  if (signal?.aborted) return undefined
  let cwd, closed
  try {
    cwd = mkdtempSync(join(tmpdir(), "magpie-droid-probe-"))
    writeFileSync(join(cwd, "owner.json"), JSON.stringify({ kind: "factory-droid-probe", version: 1, host: process.pid }), { mode: 0o600 })
    const [bin, args] = droidCommand(["exec", "--list-tools"])
    const probe = runCLI(bin, args, {
      cwd, env: childEnv(key, runtimeHome(key)),
      signal, timeout: 15_000, killSignal: "SIGKILL", windowsHide: true, windowsVerbatimArguments: args[0] === "/d",
    })
    const child = probe.child
    if (child?.pid) {
      writeFileSync(join(cwd, "owner.json"), JSON.stringify({ kind: "factory-droid-probe", version: 1, host: process.pid, child: child.pid }), { mode: 0o600 })
    }
    closed = child ? Promise.all([
      !child.pid || child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise(resolve => child.once("exit", resolve)),
      new Promise(resolve => child.once("close", resolve)),
    ]) : undefined
    const { stdout } = await probe
    return /^\s*(?:[•*-]\s*)?GenerateImage\b/m.test(stdout)
  } catch { return undefined } finally {
    await closed
    try { if (cwd) rmSync(cwd, { recursive: true, force: true }) } catch {}
  }
}

async function discover(key, signal, publishChat) {
  const rpc = connect({ key, signal })
  const stop = new AbortController()
  let probe, imageAvailable
  try {
    const caps = await rpc.initialize()
    const listed = caps._meta?.factory?.modelsList
    if (listed) {
      try {
        if (caps.promptCapabilities?.image) {
          const probeSignal = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal
          probe = hasImageTool(key, probeSignal).then(found => { imageAvailable = found })
        }
        const { models } = await rpc.request("_factory/models/list", {})
        const rows = normalize(models, !!caps.promptCapabilities?.image)
        rpc.close()
        if (rows.length > 1 && probe) {
          if (imageAvailable === undefined) publishChat(rows)
          await probe
          signal?.throwIfAborted()
          if (imageAvailable === undefined) throw failure(503, "Droid could not list its installed tools.")
          if (imageAvailable) return [...rows, ["droid-image", "Factory Droid Image", true, []]]
        }
        return rows
      } catch (error) {
        if (error.rpcCode !== -32601) throw error
        stop.abort()
      }
    }
    const { models, configOptions } = await rpc.newSession()
    const image = !!caps.promptCapabilities?.image
    const legacy = models?.availableModels
    if (Array.isArray(legacy) && legacy.length) {
      return normalize(legacy.map(m => ({ ...m, id: m.modelId, displayName: m.name })), image)
    }
    const picker = configOption(configOptions, "model")
    if (Array.isArray(picker?.options)) {
      return normalize(optionValues(picker).map(m => ({ ...m, id: m.value, displayName: m.name })), image)
    }
    if (Array.isArray(legacy)) return normalize([], image)
    throw failure(502, "Droid did not provide session models.")
  } finally {
    stop.abort()
    rpc.close()
    await probe
  }
}

function validRow(row) {
  if (!Array.isArray(row) || ![4, 5].includes(row.length)) return false
  const [id, name, image, efforts, limit] = row
  if (row.length === 5 && (!positive(limit?.context) || !positive(limit?.output))) return false
  return typeof id === "string" && id.length > 0 && typeof name === "string" && typeof image === "boolean" &&
    Array.isArray(efforts) && efforts.every(e => typeof e === "string")
}

function readSnapshot(file) {
  if (!file) return
  try {
    if (statSync(file).size > 2_000_000) return
    const data = JSON.parse(readFileSync(file, "utf8"))
    const age = Date.now() - data.at
    if (data.version !== 1 || !Number.isSafeInteger(data.at) || age < -clockSkewMs || age >= keepFor || !Array.isArray(data.rows)) return
    if (!data.rows.every(validRow)) return
    return { at: data.at, rows: data.rows }
  } catch {}
}

function saveSnapshot(file, at, rows) {
  if (!file) return
  const dir = dirname(file)
  const temp = file + "." + randomUUID() + ".tmp"
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(temp, JSON.stringify({ version: 1, at, rows }), { mode: 0o600, flag: "wx" })
    renameSync(temp, file)
    const files = readdirSync(dir).filter(name => /^[a-f0-9]{64}\.json$/.test(name))
    if (files.length > maximumEntries) {
      const oldest = files.map(name => ({ name, at: statSync(join(dir, name)).mtimeMs })).sort((a, b) => b.at - a.at)
      for (const { name } of oldest.slice(maximumEntries)) rmSync(join(dir, name), { force: true })
    }
  } catch {} finally {
    try { rmSync(temp, { force: true }) } catch {}
  }
}

async function waitForFirstList(pending, signal) {
  let timer
  try {
    const deadline = new Promise(resolve => { timer = setTimeout(resolve, 6_000) })
    await untilAborted(Promise.race([pending, deadline]), signal)
  } finally { clearTimeout(timer) }
}

export function createCatalog() {
  const entries = new Map()
  // OpenCode may ask for warming() after reloading its UI, by which time the
  // complete list can already be ready. It still needs one more read.
  let refreshOwed = false
  // Without a credential marker every lookup has to verify its own account.
  // After a provisional reply, let one new lookup finish both checks. Only
  // this scheduling flag survives the original lookup, never its catalog.
  let finishNextLocalList = false
  function trimEntries() {
    for (const [id, entry] of entries) {
      if (entries.size <= maximumEntries) break
      if (!entry.pending) entries.delete(id)
    }
  }
  return {
    async models(savedKey, signal, waitForCatalog = false) {
      signal?.throwIfAborted()
      const key = savedKey || process.env.FACTORY_API_KEY
      const owner = accountScope(key)
      const id = owner ? createHash("sha256").update(JSON.stringify([owner, executableIdentity()])).digest("hex") : Symbol()
      const finishLocalList = !owner && finishNextLocalList
      if (!owner) finishNextLocalList = false
      const file = key ? join(cacheDirectory("models"), id + ".json") : undefined
      let entry = entries.get(id)
      if (!entry) {
        entry = { snapshot: readSnapshot(file), nextAttempt: 0 }
        entries.set(id, entry)
      }
      const now = Date.now()
      if (entry.snapshot && (now - entry.snapshot.at >= keepFor || entry.snapshot.at - now > clockSkewMs)) entry.snapshot = undefined
      if (entry.snapshot && !entry.snapshot.provisional && now - entry.snapshot.at < freshFor) {
        trimEntries()
        return asModels(entry.snapshot.rows, entry.snapshot.provisional)
      }
      if (!entry.pending && now >= entry.nextAttempt) {
        let ready
        entry.firstList = new Promise(resolve => { ready = resolve })
        entry.pending = discover(key, owner ? undefined : signal, rows => {
          if (!entry.snapshot || entry.snapshot.provisional) entry.snapshot = { at: Date.now(), rows, provisional: true }
          ready()
        }).then(rows => {
          const at = Date.now()
          entry.snapshot = { at, rows }
          entry.error = undefined
          saveSnapshot(file, at, rows)
        }).catch(error => {
          entry.error = error
          entry.nextAttempt = Date.now() + retryAfter
          if (error.status === 401 || error.status === 403) {
            entry.snapshot = undefined
            try { if (file) rmSync(file, { force: true }) } catch {}
          }
        }).finally(() => {
          if (!owner) {
            entries.delete(id)
            if (entry.returnedPartial && !entry.error) finishNextLocalList = true
          }
          entry.pending = undefined
          ready()
          trimEntries()
        })
      }
      if ((waitForCatalog || finishLocalList) && entry.pending) await untilAborted(entry.pending, signal)
      else if (!entry.snapshot && entry.pending) await waitForFirstList(entry.firstList, signal)
      signal?.throwIfAborted()
      if (entry.pending) {
        refreshOwed = true
        if (!owner) entry.returnedPartial = true
      }
      if (entry.snapshot) return asModels(entry.snapshot.rows, entry.snapshot.provisional)
      if (entry.error) throw entry.error
      return asModels([], true)
    },
    warming() {
      const pending = [...entries.values()].map(e => e.pending).filter(Boolean)
      // OpenCode can finish reloading the provisional list after the probe exits.
      if (pending.length || refreshOwed) {
        refreshOwed = false
        return Promise.all(pending)
      }
    },
  }
}
