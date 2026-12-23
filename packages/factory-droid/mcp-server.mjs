// Droid can start separate stdio servers for discovery and for the session.
// Only a server with a pending tool call needs to watch for replies.
import { randomUUID } from "node:crypto"
import { readFileSync, unlinkSync } from "node:fs"
import { dirname, join } from "node:path"
import { createInterface } from "node:readline"
import { publish, watchMailbox } from "./mailbox.mjs"

const manifest = process.argv[2]
const dir = dirname(manifest)
const tools = JSON.parse(readFileSync(manifest, "utf8"))
let mailbox, closed = false
const pending = new Map()

function shutdown(error = new Error("Droid session closed")) {
  if (closed) return
  closed = true
  mailbox?.close()
  for (const request of pending.values()) request.reject(error)
  pending.clear()
  process.stdin.destroy()
}

function receiveResult(name) {
  const request = pending.get(name)
  if (!request) return
  const path = join(dir, name)
  const result = JSON.parse(readFileSync(path, "utf8"))
  unlinkSync(path)
  pending.delete(name)
  if (!pending.size) {
    mailbox.close()
    mailbox = undefined
  }
  request.resolve(result)
}

async function handle(request) {
  switch (request.method) {
    case "initialize": return { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "magpie", version: "1" } }
    case "ping": return {}
    case "tools/list": return { tools }
    case "tools/call": {
      const { name, arguments: input = {} } = request.params ?? {}
      if (!tools.some(t => t.name === name)) throw Object.assign(new Error("Unknown caller tool"), { code: -32602 })
      const id = randomUUID()
      publish(dir, "call-" + id, { name, input })
      mailbox ??= watchMailbox(dir, "result-", receiveResult, shutdown)
      return new Promise((resolve, reject) => pending.set("result-" + id, { resolve, reject }))
    }
    default: throw Object.assign(new Error("Method not found"), { code: -32601 })
  }
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
process.stdout.on("error", shutdown)
lines.on("close", () => shutdown())
lines.on("line", async line => {
  if (closed) return
  let request
  try { request = JSON.parse(line) } catch { return }
  if (request?.id == null) return
  const reply = { jsonrpc: "2.0", id: request.id }
  try { reply.result = await handle(request) }
  catch (error) { reply.error = { code: error.code ?? -32603, message: error.message } }
  if (!closed) {
    try { process.stdout.write(JSON.stringify(reply) + "\n") } catch (error) { shutdown(error) }
  }
})
