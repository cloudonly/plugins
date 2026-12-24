import { createHash, randomUUID } from "node:crypto"
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { cacheDirectory, clockSkewMs, factoryHome, processAlive } from "./platform.mjs"
import { join, sep } from "node:path"

const lifetime = 24 * 60 * 60_000
const gcGapMs = 10 * 60_000
const directory = () => cacheDirectory("sessions")
const madeDirectory = () => cacheDirectory("made-sessions")
const activeDirectory = () => cacheDirectory("active-sessions")
const pruneStampFile = () => join(madeDirectory(), "pruned.at")
const BRIDGE_TAIL = /magpie-factory-droid-[a-zA-Z0-9_-]{6}$/
const bridgeSlug = slug => typeof slug === "string" && BRIDGE_TAIL.test(slug) && !/[\\/]/.test(slug)
const recordFile = (home, slug) => join(madeDirectory(), createHash("sha256").update(home + "\0" + slug).digest("hex") + ".json")

function validCheckpoint(data) {
  const age = Date.now() - data?.at
  return Number.isSafeInteger(data?.at) && age >= -clockSkewMs && age < lifetime &&
    typeof data.id === "string" && typeof data.selection?.model === "string" &&
    (data.home === undefined || typeof data.home === "string") &&
    (data.pendingDigests === undefined || (Array.isArray(data.pendingDigests) &&
      data.pendingDigests.every(d => typeof d === "string" && /^[a-f0-9]{64}$/.test(d)))) &&
    ["inputTokens", "outputTokens", "cacheReadTokens", "cacheCreationTokens"].every(f => Number.isSafeInteger(data.usage?.[f]) && data.usage[f] >= 0) &&
    /^magpie-factory-droid-[a-zA-Z0-9_-]{6}$/.test(data.dir) &&
    /^mp[0-9a-f]{8}$/.test(data.server) && /^[\w-]{1,128}$/.test(data.id)
}

// Track live sessions across host processes so cross-process GC cannot delete
// a session directory after takeCheckpoint consumes the single-use cursor.
export function acquireSessionLease(home, dirOrSlug, childPid) {
  const tail = typeof dirOrSlug === "string" ? dirOrSlug.match(BRIDGE_TAIL)?.[0] : undefined
  if (!home || !tail) return () => {}
  const dir = activeDirectory()
  const file = join(dir, randomUUID() + ".json")
  const temp = file + ".tmp"
  const payload = { version: 1, home, dir: tail, host: process.pid, ...(childPid ? { child: childPid } : {}), at: Date.now() }
  let active = false
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(temp, JSON.stringify(payload), { mode: 0o600, flag: "wx" })
    renameSync(temp, file)
    active = true
  } catch {} finally { try { unlinkSync(temp) } catch {} }
  return () => {
    if (!active) return
    active = false
    try { unlinkSync(file) } catch {}
  }
}

// Each exact history is a single-use cursor. Claim it before advancing Droid,
// but never consume a checkpoint written for a different Droid HOME.
export function takeCheckpoint(key, expectedHome, { holdLease = false } = {}) {
  if (!key) return
  const file = join(directory(), key + ".json")
  let lease
  if (expectedHome !== undefined || holdLease) {
    try {
      const peek = JSON.parse(readFileSync(file, "utf8"))
      if (expectedHome !== undefined && (peek?.home ?? factoryHome()) !== expectedHome) return
      if (holdLease && validCheckpoint(peek)) lease = acquireSessionLease(peek.home ?? factoryHome(), peek.dir)
    } catch { return }
  }
  const claimed = file + "." + randomUUID()
  try {
    renameSync(file, claimed)
    const data = JSON.parse(readFileSync(claimed, "utf8"))
    if (!validCheckpoint(data)) { lease?.(); return }
    if (expectedHome !== undefined && (data.home ?? factoryHome()) !== expectedHome) {
      lease?.()
      try { renameSync(claimed, file) } catch {}
      return
    }
    if (holdLease) {
      lease ??= acquireSessionLease(data.home ?? factoryHome(), data.dir)
      return { ...data, releaseLease: lease }
    }
    return data
  } catch {
    lease?.()
  } finally {
    try { unlinkSync(claimed) } catch {}
  }
}

export function saveCheckpoint(key, data) {
  if (!key || !data) return
  const dir = directory()
  const file = join(dir, key + ".json"), temp = file + "." + randomUUID()
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(temp, JSON.stringify({ ...data, at: Date.now() }), { mode: 0o600, flag: "wx" })
    renameSync(temp, file)
    const recent = []
    for (const name of readdirSync(dir)) {
      if (!/^[a-f0-9]{64}\.json(?:\.[a-f0-9-]{36})?$/.test(name)) continue
      const path = join(dir, name)
      const st = statSync(path, { throwIfNoEntry: false })
      if (!st) continue
      if (Date.now() - st.mtimeMs >= lifetime) {
        try { unlinkSync(path) } catch {}
      } else if (name.endsWith(".json")) recent.push([path, st.mtimeMs])
    }
    for (const [path] of recent.sort((a, b) => b[1] - a[1]).slice(128)) {
      try { unlinkSync(path) } catch {}
    }
  } catch {} finally { try { unlinkSync(temp) } catch {} }
}

// Safely remove a bridge-created Droid session folder under <home>/.factory/sessions/<slug>.
// Returns "removed", "gone" (already absent), or "kept" (still fresh, symlink, or delete failed).
export function removeSessionDir(home, slug, cutoff) {
  if (!home || !bridgeSlug(slug)) return "kept"
  let sessionsRoot
  try {
    sessionsRoot = realpathSync(join(home, ".factory", "sessions"))
  } catch (error) {
    return error?.code === "ENOENT" ? "gone" : "kept"
  }
  try {
    const target = join(sessionsRoot, slug)
    const st = lstatSync(target, { throwIfNoEntry: false })
    if (!st) return "gone"
    if (st.isSymbolicLink() || !st.isDirectory()) return "kept"
    if (cutoff != null && st.mtimeMs > cutoff) return "kept"
    const realTarget = realpathSync(target)
    if (!realTarget.startsWith(sessionsRoot + sep)) return "kept"
    rmSync(realTarget, { recursive: true, force: true })
    return lstatSync(realTarget, { throwIfNoEntry: false }) ? "kept" : "removed"
  } catch { return "kept" }
}

// Store one atomic record per (home, slug) so concurrent host processes never
// overwrite each other's registrations and no fixed cap drops older sessions.
export function recordSession(home, slug, now = Date.now()) {
  if (!home || !bridgeSlug(slug)) return
  const dir = madeDirectory()
  const file = recordFile(home, slug)
  const temp = file + "." + randomUUID() + ".tmp"
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(temp, JSON.stringify({ version: 1, home, slug, at: now }), { mode: 0o600, flag: "wx" })
    renameSync(temp, file)
  } catch {} finally { try { unlinkSync(temp) } catch {} }
}

export function forgetSession(home, slug) {
  if (!home || !bridgeSlug(slug)) return
  try { unlinkSync(recordFile(home, slug)) } catch {}
}

function migrateLegacyLedger() {
  const legacy = join(directory(), "made-sessions.json")
  const claimed = legacy + "." + randomUUID() + ".migrating"
  try { renameSync(legacy, claimed) } catch { return }
  try {
    const data = JSON.parse(readFileSync(claimed, "utf8"))
    if (data?.version === 1 && data.sessions && typeof data.sessions === "object" && !Array.isArray(data.sessions)) {
      for (const [slug, entry] of Object.entries(data.sessions)) {
        const at = Number(entry?.at)
        if (typeof entry?.home !== "string" || !bridgeSlug(slug) || !Number.isFinite(at)) continue
        if (statSync(recordFile(entry.home, slug), { throwIfNoEntry: false })) continue
        recordSession(entry.home, slug, at)
      }
    }
  } catch {} finally { try { unlinkSync(claimed) } catch {} }
}

function activeLeaseDirs() {
  const dirs = new Set()
  const dir = activeDirectory()
  let names
  try { names = readdirSync(dir) } catch { return dirs }
  for (const name of names) {
    if (!/^[a-f0-9-]{36}\.json$/.test(name)) continue
    const file = join(dir, name)
    try {
      const lease = JSON.parse(readFileSync(file, "utf8"))
      const hostAlive = Number.isSafeInteger(lease?.host) && lease.host > 0 && processAlive(lease.host)
      const childAlive = Number.isSafeInteger(lease?.child) && lease.child > 0 && processAlive(lease.child)
      if (!hostAlive && !childAlive) {
        try { unlinkSync(file) } catch {}
        continue
      }
      if (typeof lease.home === "string" && typeof lease.dir === "string" && BRIDGE_TAIL.test(lease.dir)) {
        dirs.add(lease.home + "\0" + lease.dir)
      }
    } catch {}
  }
  return dirs
}

function liveCheckpointDirs(now) {
  const dirs = new Set()
  try {
    const dir = directory()
    for (const name of readdirSync(dir)) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue
      try {
        const data = JSON.parse(readFileSync(join(dir, name), "utf8"))
        if (Number.isSafeInteger(data?.at) && now - data.at < lifetime && typeof data?.dir === "string") {
          dirs.add((data.home ?? factoryHome()) + "\0" + data.dir)
        }
      } catch {}
    }
  } catch {}
  return dirs
}

export function pruneSessions({ activeSlugs = new Set(), ttlMs = lifetime, minGapMs = gcGapMs, now = Date.now() } = {}) {
  if (!(ttlMs > 0)) return 0
  migrateLegacyLedger()
  const dir = madeDirectory()
  let entries
  try { entries = readdirSync(dir).filter(name => /^[a-f0-9]{64}\.json$/.test(name)) } catch { return 0 }
  if (!entries.length) return 0
  const stamp = pruneStampFile()
  if (minGapMs > 0) {
    try {
      const last = Number(readFileSync(stamp, "utf8"))
      if (Number.isFinite(last) && last <= now && now - last < minGapMs) return 0
    } catch {}
  }
  const cutoff = now - ttlMs
  const held = liveCheckpointDirs(now)
  const active = activeLeaseDirs()
  let removed = 0
  for (const name of entries) {
    const file = join(dir, name)
    let entry
    try { entry = JSON.parse(readFileSync(file, "utf8")) } catch { continue }
    const at = Number(entry?.at)
    if (!Number.isFinite(at) || at > cutoff) continue
    if (typeof entry.home !== "string" || !bridgeSlug(entry.slug)) {
      try { unlinkSync(file) } catch {}
      continue
    }
    if (activeSlugs.has(entry.slug)) continue
    const tail = entry.slug.match(BRIDGE_TAIL)?.[0]
    if (tail && (held.has(entry.home + "\0" + tail) || active.has(entry.home + "\0" + tail))) continue
    const status = removeSessionDir(entry.home, entry.slug, cutoff)
    if (status === "removed" || status === "gone") {
      if (status === "removed") removed++
      // Only remove the record after confirming deletion or absence; "kept" retries later.
      try { unlinkSync(file) } catch {}
    }
  }
  const temp = stamp + "." + randomUUID() + ".tmp"
  try {
    writeFileSync(temp, String(now), { mode: 0o600, flag: "wx" })
    renameSync(temp, stamp)
  } catch {} finally { try { unlinkSync(temp) } catch {} }
  return removed
}
