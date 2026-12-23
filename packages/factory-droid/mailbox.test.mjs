import { expect, spyOn, test } from "bun:test"
import { spawn } from "node:child_process"
import { EventEmitter, once } from "node:events"
import fs, { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { publish, watchMailbox } from "./mailbox.mjs"

test("only complete files wake the mailbox and watch errors restore fast polling", () => {
  const dir = mkdtempSync(join(tmpdir(), "droid-mailbox-"))
  const watcher = new EventEmitter()
  watcher.close = () => {}
  let notify, mailbox
  const watch = spyOn(fs, "watch").mockImplementation((_, options, listener) => { notify = listener; return watcher })
  const intervals = spyOn(globalThis, "setInterval")
  const timeouts = spyOn(globalThis, "setTimeout")
  const name = "call-" + "a".repeat(36)
  const seen = []
  function runQueuedScan() {
    clearTimeout(timeouts.mock.results.at(-1).value)
    timeouts.mock.calls.at(-1)[0]()
  }
  try {
    mailbox = watchMailbox(dir, "call-", file => seen.push(file), error => { throw error })
    expect(intervals.mock.calls.at(-1)[1]).toBe(1000)
    runQueuedScan()
    const initial = timeouts.mock.calls.length
    notify("change", name + ".tmp")
    notify("rename", ".tmp-" + name)
    expect(timeouts.mock.calls.length).toBe(initial)
    publish(dir, name, { name: "report" })
    notify("rename", name)
    expect(timeouts.mock.calls.length).toBe(initial + 1)
    runQueuedScan()
    expect(seen).toEqual([name])
    watcher.emit("error", new Error("watch failed"))
    expect(intervals.mock.calls.at(-1)[1]).toBe(75)
    const count = intervals.mock.calls.length
    mailbox.close()
    watcher.emit("error", new Error("late event"))
    expect(intervals.mock.calls.length).toBe(count)
  } finally {
    mailbox?.close()
    timeouts.mockRestore()
    intervals.mockRestore()
    watch.mockRestore()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("the MCP process exits cleanly if Droid closes its output pipe first", async () => {
  const dir = mkdtempSync(join(tmpdir(), "droid-closed-"))
  const manifest = join(dir, "tools.json")
  writeFileSync(manifest, "[]")
  const child = spawn(process.execPath, [fileURLToPath(new URL("./mcp-server.mjs", import.meta.url)), manifest], { timeout: 3000 })
  try {
    const exit = once(child, "exit")
    child.stdout.destroy()
    child.stdin.write('{"id":1,"method":"ping"}\n')
    expect(await exit).toEqual([0, null])
  } finally {
    child.stdin.end()
    rmSync(dir, { recursive: true, force: true })
  }
})
