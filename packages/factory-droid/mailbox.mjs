// The MCP subprocess and the ACP client share this session's private directory.
// Rename publishes a complete request/result, including large tool outputs.
import fs, { readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const rescanMs = 1000
const pollMs = 75
const batchMs = 5

export function publish(dir, name, value) {
  const temp = join(dir, ".tmp-" + name)
  writeFileSync(temp, JSON.stringify(value), { mode: 0o600 })
  renameSync(temp, join(dir, name))
}

// A directory watch can coalesce renames, or miss events on network mounts.
// Scan complete files on notification and keep a slow fallback for lost events.
export function watchMailbox(dir, prefix, accept, onError) {
  let watcher, queued, fallback, closed = false
  const published = file => file.startsWith(prefix) && /^[a-f0-9-]{36}$/.test(file.slice(prefix.length))
  function scan() {
    if (closed) return
    try {
      for (const file of readdirSync(dir)) if (published(file)) accept(file)
    } catch (error) { onError(error) }
  }
  function schedule(_, name) {
    if (closed || queued || (name && !published(name))) return
    // Coalesce a burst of parallel requests into the same scan.
    queued = setTimeout(() => { queued = undefined; scan() }, prefix === "call-" ? batchMs : 0).unref()
  }
  function poll() {
    if (closed) return
    watcher?.close()
    watcher = undefined
    clearInterval(fallback)
    fallback = setInterval(scan, pollMs).unref()
  }
  try {
    watcher = fs.watch(dir, { persistent: false }, schedule)
    watcher.on("error", poll)
    fallback = setInterval(scan, rescanMs).unref()
  } catch { poll() }
  schedule()
  return { close() {
    closed = true
    clearInterval(fallback)
    clearTimeout(queued)
    watcher?.close()
  } }
}

export function receiveToolCalls(dir, onCall, onError) {
  function accept(file) {
    const path = join(dir, file)
    const call = JSON.parse(readFileSync(path, "utf8"))
    unlinkSync(path)
    // The native prompt can no longer consume the complete batch. Stop it
    // before Droid retries independently of the client that owns the tools.
    if (call.cancelled) throw new Error("Droid cancelled a pending MCP tool call.")
    const id = file.slice(5)
    Promise.resolve().then(() => onCall(id, call)).then(result => {
      publish(dir, "result-" + id, result)
    }).catch(onError)
  }
  return watchMailbox(dir, "call-", accept, onError)
}
