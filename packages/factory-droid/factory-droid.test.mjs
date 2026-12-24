import { afterAll, beforeAll, expect, test } from "bun:test"
import { fileURLToPath } from "node:url"
import plugin from "./opencode.mjs"

const bin = process.env.FACTORY_DROID_BIN
let hooks, opts
beforeAll(async () => {
  process.env.FACTORY_DROID_BIN = fileURLToPath(new URL("./test/fake-droid.mjs", import.meta.url))
  hooks = await plugin.server()
  opts = await hooks.auth.loader(async () => ({ type: "api", key: "test-key" }))
})
afterAll(() => {
  if (bin === undefined) delete process.env.FACTORY_DROID_BIN
  else process.env.FACTORY_DROID_BIN = bin
})
const send = (body, signal, headers) => opts.fetch(opts.baseURL + "/messages", {
  method: "POST", body: JSON.stringify({ model: "fake", messages: [{ role: "user", content: "hello" }], ...body }), signal, headers,
})
const events = (sse) => sse.split("\n").filter((line) => line.startsWith("data: ")).map((line) => JSON.parse(line.slice(6)))

test("ACP lists enabled models and checks local login", async () => {
  const models = await hooks.provider.models()
  await hooks.provider.warming()
  expect((await hooks.provider.models()).fake.name).toBe("Fake model")
  expect((await hooks.provider.models()).fake.variants).toEqual({ low: { effort: "low" } })
  expect(Object.keys(models)).not.toContain("locked")
  const login = await hooks.auth.methods[0].authorize()
  expect(await login.callback()).toMatchObject({ type: "success" })
  const saved = process.env.FACTORY_API_KEY
  try {
    process.env.FACTORY_API_KEY = "bad"
    expect(await login.callback()).toMatchObject({ type: "failed", error: "Authentication required" })
  } finally {
    if (saved === undefined) delete process.env.FACTORY_API_KEY
    else process.env.FACTORY_API_KEY = saved
  }
})
test("Messages through Request input retains model, image, text and usage", async () => {
  const r = await opts.fetch(new Request(opts.baseURL + "/messages", { method: "POST",
    body: JSON.stringify({ model: "fake", system: "be brief", messages: [{ role: "user", content: [
      { type: "image", source: { type: "base64", media_type: "image/png", data: "YQ==" } }, { type: "text", text: "hello" },
    ] }] }),
  }))
  expect(r.status).toBe(200)
  const m = await r.json()
  expect(m.content[0]).toEqual({ type: "thinking", thinking: "thinking" })
  expect(m.content[1].text).toMatch(/fake:.*be brief.*image\/pnghello/s)
  expect(m.content[1].text).not.toContain("foreign")
  expect(m.usage).toEqual({ input_tokens: 9, output_tokens: 4 })
  expect(m.stop_reason).toBe("end_turn")
})
test("reasoning effort is set after selecting the requested model", async () => {
  const response = await send({ output_config: { effort: "low" }, messages: [{ role: "user", content: "check effort" }] })
  expect(response.status).toBe(200)
})
test("an effort level the model does not offer is left to Droid", async () => {
  const response = await send({ output_config: { effort: "medium" }, messages: [{ role: "user", content: "unsupported effort" }] })
  expect(response.status).toBe(200)
  expect((await response.json()).content.at(-1).text).toContain("fake:")
})
test("an advertised effort must match the level Droid reports", async () => {
  const saved = process.env.FAKE_DROID_IGNORE_EFFORT
  process.env.FAKE_DROID_IGNORE_EFFORT = "1"
  try {
    const response = await send({ output_config: { effort: "low" } })
    expect(response.status).toBe(502)
    expect((await response.json()).error.message).toContain("did not apply the requested reasoning effort")
  } finally {
    if (saved === undefined) delete process.env.FAKE_DROID_IGNORE_EFFORT
    else process.env.FAKE_DROID_IGNORE_EFFORT = saved
  }
})
test("an effort level Droid does not know is reported as the client's error", async () => {
  const response = await send({ output_config: { effort: "__bogus__" }, messages: [{ role: "user", content: "unknown effort" }] })
  expect(response.status).toBe(400)
  expect((await response.json()).error.message).toContain("Invalid reasoning effort value")
})
test("a line Droid prints on stdout outside ACP is ignored", async () => {
  process.env.FAKE_DROID_NOTICE = "droid: a new version is available"
  try {
    const response = await send({ messages: [{ role: "user", content: "a notice on stdout" }] })
    expect(response.status).toBe(200)
    expect((await response.json()).content.at(-1).text).toContain("fake:")
  } finally { delete process.env.FAKE_DROID_NOTICE }
})
test("a line Droid prints on stdout that is not a JSON object is ignored", async () => {
  process.env.FAKE_DROID_NOTICE = "null"
  try {
    const response = await send({ messages: [{ role: "user", content: "a bare null on stdout" }] })
    expect(response.status).toBe(200)
  } finally { delete process.env.FAKE_DROID_NOTICE }
})
test("a synchronous write failure rejects pending work and releases the session", async () => {
  const { connect, workspaceReleased } = await import("./acp.mjs")
  const { basename } = await import("node:path")
  const { existsSync } = await import("node:fs")
  const rpc = connect({})
  try {
    await rpc.initialize()
    const { sessionId } = await rpc.newSession()
    const waiting = rpc.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "wait-until-abort" }] })
    const broken = {}
    broken.self = broken
    const failed = await Promise.allSettled([waiting, rpc.request("test", broken)])
    expect(failed.map(r => r.status)).toEqual(["rejected", "rejected"])
    expect(rpc.ended).toBe(true)
    await workspaceReleased(basename(rpc.cwd))
    expect(existsSync(rpc.cwd)).toBe(false)
  } finally { rpc.close() }
})

test("a host exit releases the workspace of its still-open Droid process", async () => {
  const { spawnSync } = await import("node:child_process")
  const { existsSync } = await import("node:fs")
  const url = new URL("./acp.mjs", import.meta.url).href
  const result = spawnSync(process.execPath, ["-e", [
    'import { connect } from ' + JSON.stringify(url),
    'const rpc = connect({})',
    'await rpc.initialize()',
    'await rpc.newSession()',
    'console.log(rpc.cwd)',
    'process.exit(0)',
  ].join("\n")], { encoding: "utf8", timeout: 4000 })
  expect(result.status).toBe(0)
  expect(result.stdout.trim()).toContain("magpie-factory-droid-")
  expect(existsSync(result.stdout.trim())).toBe(false)
})

test("a prompt waits for Droid as long as Droid keeps sending output", async () => {
  const { connect } = await import("./acp.mjs")
  let chunks = 0
  const rpc = connect({ onUpdate: update => { if (update.content?.type === "text") chunks++ } })
  try {
    await rpc.initialize()
    const { sessionId } = await rpc.newSession()
    const result = await rpc.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "stream-then-end" }] }, 600)
    expect(result.stopReason).toBe("end_turn")
    expect(chunks).toBe(30)
  } finally { rpc.close() }
}, 8_000)
test("output while Droid waits for the client's tools does not start the prompt timeout", async () => {
  const { connect } = await import("./acp.mjs")
  const rpc = connect({})
  try {
    await rpc.initialize()
    const { sessionId } = await rpc.newSession()
    const prompt = rpc.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "update-then-wait" }] }, 500).catch(error => error)
    rpc.waitForTools(true)
    await new Promise(resolve => setTimeout(resolve, 900))
    rpc.close()
    expect(await prompt).toMatchObject({ message: "Droid connection closed" })
  } finally { rpc.close() }
}, 8_000)
test("Claude Code replays inline instructions in order, including a trailing system message", async () => {
  const response = await send({ stream: true, system: "top", messages: [
    { role: "system", content: [{ type: "text", text: "first" }] },
    { role: "assistant", content: "past" },
    { role: "developer", content: "brief" },
    { role: "user", content: "PRs?" },
    { role: "system", content: "skill available" },
  ] })
  expect(response.status).toBe(200)
  const trace = events(await response.text())
  const reply = trace.filter(e => e.delta?.type === "text_delta").map(e => e.delta.text).join("")
  expect(reply).toContain("top\nsystem:\nfirst\nassistant:\npast\ndeveloper:\nbrief\nuser:\nPRs?\nsystem:\nskill available")
})
const report = { name: "report", input_schema: { type: "object" } }
const receipt = (call, value) => ({ role: "user", content: [{ type: "tool_result", tool_use_id: call.id, content: value }] })

test("the relay outlasts the longest client timeout, including time to return a background job", async () => {
  const { prepareWorkspace, toolWait } = await import("./acp.mjs")
  const { readFileSync, rmSync } = await import("node:fs")
  const { join } = await import("node:path")
  const { cwd, serverName } = prepareWorkspace({ tools: [{ name: "Bash", inputSchema: { type: "object" } }] })
  try {
    const server = JSON.parse(readFileSync(join(cwd, ".factory/mcp.json"), "utf8")).mcpServers[serverName]
    const wait = (...values) => toolWait(values.map(timeout => ({ tool: { input: { timeout } } })))
    expect(wait(undefined)).toBeGreaterThan(602_540)
    expect(wait(30_000)).toBe(wait(undefined))
    expect(wait(900_000, 30_000)).toBeGreaterThan(900_000)
    expect(wait(30_000, 900_000)).toBe(wait(900_000))
    expect(wait("900000", Infinity, -1)).toBe(wait(undefined))
    expect(wait(Number.MAX_SAFE_INTEGER)).toBeLessThan(server.timeout)
    expect(server.timeout).toBeLessThan(60 * 60_000)
  } finally { rmSync(cwd, { recursive: true, force: true }) }
})

test("Script can discover and call the client's Read but cannot use Droid's own tools", async () => {
  const { prepareWorkspace } = await import("./acp.mjs")
  const { readFileSync, rmSync } = await import("node:fs")
  const { spawnSync } = await import("node:child_process")
  const tools = [{ name: "Read", inputSchema: { type: "object" } }]
  for (const options of [{ tools }, {}, { builtin: "GenerateImage" }, { builtin: "WebSearch" }]) {
    const { cwd, settings, serverName } = prepareWorkspace(options)
    try {
      const [guard] = JSON.parse(readFileSync(settings, "utf8")).hooks.PreToolUse
      const blocks = name => guard.matcher === "*" || new RegExp(guard.matcher).test(name)
      for (const name of ["Read", "Execute", "Write", "WaitFor", "ScriptOther", "other__Read", "mcp__other__Read"]) {
        expect(blocks(name)).toBe(true)
      }
      expect(blocks("Script")).toBe(!options.tools)
      if (!options.tools) continue
      for (const name of ["ToolSearch", serverName + "__Read", serverName + "___Read", "mcp__" + serverName + "__Read"]) {
        expect(blocks(name)).toBe(false)
      }
      const denied = spawnSync(guard.hooks[0].command, { cwd, shell: true, encoding: "utf8" })
      expect(denied.status).toBe(2)
      expect(denied.stderr).toContain("MCP")
    } finally { rmSync(cwd, { recursive: true, force: true }) }
  }
})

test("a Script call reaches the client and resumes with the client's result", async () => {
  const tools = [{ name: "Read", input_schema: { type: "object", properties: { file_path: { type: "string" } } } }]
  const messages = [{ role: "user", content: "script-only read" }]
  const first = await (await send({ tools, messages })).json()
  expect(first.stop_reason).toBe("tool_use")
  expect(first.content[0]).toMatchObject({ type: "tool_use", name: "Read", input: { file_path: "sample.txt" } })
  messages.push({ role: "assistant", content: first.content }, receipt(first.content[0], "sample from client"))
  const last = await (await send({ tools, messages })).json()
  expect(last.stop_reason).toBe("end_turn")
  expect(last.content[0].text).toContain("sample from client")
})

test("forced tool choice restricts the MCP manifest and requires a call", async () => {
  const messages = [{ role: "user", content: "call report" }]
  const body = { tools: [{ name: "other", input_schema: { type: "object" } }, report], tool_choice: { type: "tool", name: "report" }, messages }
  const first = await (await send(body)).json()
  expect(first.content[0].name).toBe("report")
  messages.push({ role: "assistant", content: first.content }, receipt(first.content[0], "received"))
  const end = await send(body)
  expect(end.status).toBe(502)
  expect((await end.json()).error.message).toContain("without calling the required tool")
})

test("two sequential tools return to the same native prompt and retries preserve IDs", async () => {
  const tools = [report], messages = [{ role: "user", content: "two calls" }]
  const response = await send({ tools, messages, stream: true })
  const trace = events(await response.text())
  expect(trace.at(-2).delta.stop_reason).toBe("tool_use")
  const call = trace.find(e => e.content_block?.type === "tool_use").content_block
  call.input = JSON.parse(trace.find(e => e.delta?.type === "input_json_delta").delta.partial_json)
  expect(call).toMatchObject({ name: "report", input: { word: "lime" } })
  messages.push({ role: "assistant", content: [call] }, receipt(call, "orchid"))
  const step = await (await send({ tools, messages })).json()
  expect(step.content[0]).toMatchObject({ type: "tool_use", name: "report", input: { word: "orchid" } })
  expect(step.content[0].id).not.toBe(call.id)
  expect(await (await send({ tools, messages })).json()).toEqual(step)
  const next = step.content[0]
  const wrong = [...messages.slice(0, -1), receipt({ id: "wrong-call" }, "orchid")]
  expect((await send({ tools, messages: wrong })).status).toBe(400)
  const conflict = [...messages.slice(0, -1), receipt(call, "different")]
  expect((await send({ tools, messages: conflict })).status).toBe(409)
  messages.push({ role: "assistant", content: [next] }, receipt(next, "complete"))
  messages.at(-1).content[0].is_error = true
  const simultaneous = await Promise.all([send({ tools, messages }), send({ tools, messages })])
  expect(simultaneous.map(r => r.status).sort()).toEqual([200, 409])
  const end = await simultaneous.find(r => r.ok).json()
  expect(end.stop_reason).toBe("end_turn")
  expect(end.content[0].text).toContain('MCP returned {"content":[{"type":"text","text":"complete"}],"isError":true}')
  expect(await (await send({ tools, messages })).json()).toEqual(end)
})

test("a changed history or different client account cannot answer a pending tool", async () => {
  const messages = [{ role: "user", content: "call report" }]
  const body = { tools: [report], messages }
  const first = await (await send(body)).json()
  const call = first.content[0]
  messages.push({ role: "assistant", content: [call] }, receipt(call, "peach"))
  const other = await hooks.auth.loader(() => ({ type: "api", key: "other-key" }))
  const foreign = await other.fetch(opts.baseURL + "/messages", { body: JSON.stringify({ model: "fake", ...body }) })
  expect((await foreign.json()).content.at(-1).text).toContain('"tool_result":')
  const branch = [{ role: "user", content: "a different starting point" }, ...messages.slice(1)]
  expect((await (await send({ ...body, messages: branch })).json()).content.at(-1).text).toContain('"tool_result":')
  expect((await (await send(body)).json()).content[0].text).toContain("MCP returned")
})

test("an exact session follow-up sends only the new user message", async () => {
  const headers = { "x-magpie-session": "claude:pr-session" }
  const messages = [{ role: "user", content: "original-question" }]
  const first = await (await send({ messages }, undefined, headers)).json()
  messages.push({ role: "assistant", content: first.content }, { role: "user", content: "followup" })
  const next = await (await send({ messages }, undefined, headers)).json()
  expect(next.content.at(-1).text).toBe("fake:\nuser:\nfollowup")
  messages.push({ role: "assistant", content: next.content }, { role: "user", content: "crash-now" })
  expect((await send({ messages }, undefined, headers)).status).toBe(502)
})

test("moving system cache markers keeps the live session and ignores the client token limit", async () => {
  const headers = { "x-magpie-session": "cache-marks" }
  const cache_control = { type: "ephemeral" }
  const policy = { type: "text", text: "Answer briefly." }
  const messages = [{ role: "user", content: "first" }]
  const first = await (await send({ messages, system: [{ ...policy, cache_control }], max_tokens: 512 }, undefined, headers)).json()
  messages.push({ role: "assistant", content: first.content }, { role: "user", content: "second" })
  const next = await (await send({ messages, system: [policy], cache_control, max_tokens: 1024 }, undefined, headers)).json()
  expect(next.content.at(-1).text).toBe("fake:\nuser:\nsecond")
})

test("cache markers and max_tokens cannot split one tool call into separate receipts", async () => {
  const headers = { "x-magpie-session": "one-receipt" }
  const cache_control = { type: "ephemeral" }
  const policy = { type: "text", text: "Use report." }
  const body = { tools: [report], system: [policy], max_tokens: 512, messages: [{ role: "user", content: "check" }] }
  const first = await (await send(body, undefined, headers)).json()
  body.messages.push({ role: "assistant", content: first.content })
  const follow = (value, changes = {}) => send({ ...body, ...changes,
    messages: [...body.messages, receipt(first.content[0], value)] }, undefined, headers)
  const accepted = await (await follow("pass", { system: [{ ...policy, cache_control }] })).json()
  expect(accepted.content.at(-1).text).toContain("MCP returned")
  for (const change of [{}, { cache_control }, { max_tokens: 1024 }]) {
    const retry = await (await follow("pass", change)).json()
    expect(retry.id).toBe(accepted.id)
    expect(retry.usage).toEqual({ input_tokens: 0, output_tokens: 0 })
    expect((await follow("fail", change)).status).toBe(409)
  }
})

test("Claude Code content blocks, disabled thinking and a local token estimate", async () => {
  const body = { model: "fake", thinking: { type: "disabled" }, messages: [{ role: "user", content: [
    { type: "tool_addition", tool: {} }, { type: "tool_removal", name: "old" },
    { type: "tool_result", tool_use_id: "tool_old", content: [{ type: "tool_reference", tool_name: "Read" }] },
    { type: "search_result", source: "source", title: "Found", content: [{ type: "text", text: "value" }] },
    { type: "document", source: { type: "base64", media_type: "text/plain", data: "aGVsbG8=" } },
  ] }] }
  const msg = await (await send(body)).json()
  expect(msg.content.map(b => b.type)).toEqual(["text"])
  expect(msg.content[0].text).toContain("Loaded tool: ReadFound source\nvaluehello")
  const prev = process.env.FACTORY_DROID_BIN
  try {
    process.env.FACTORY_DROID_BIN = "/missing/droid"
    const r = await opts.fetch(opts.baseURL + "/messages/count_tokens?beta=true", { body: JSON.stringify(body) })
    expect(r.status).toBe(200)
    expect((await r.json()).input_tokens).toBeGreaterThan(1)
  } finally { process.env.FACTORY_DROID_BIN = prev }
})
test("ACP, input and process errors reach the caller", async () => {
  expect((await send({ messages: [] })).status).toBe(400)
  const bad = await hooks.auth.loader(() => ({ type: "api", key: "bad" }))
  expect((await bad.fetch(opts.baseURL + "/messages", { body: JSON.stringify({ model: "fake", messages: [{ role: "user", content: "hi" }] }) })).status).toBe(401)
  const crashed = await send({ messages: [{ role: "user", content: "crash-now" }] })
  expect(crashed.status).toBe(502)
  const stream = await send({ stream: true, messages: [{ role: "user", content: "fail-now" }] })
  expect(stream.status).toBe(502)
  expect((await stream.json()).error.message).toBe("Prompt failed")
  const mid = await send({ stream: true, messages: [{ role: "user", content: "fail-mid-stream" }] })
  expect(mid.status).toBe(200)
  expect(events(await mid.text()).at(-1)).toMatchObject({ type: "error", error: { message: "Mid-stream failure" } })
})
test("Droid rate limits and permission failures keep their status without forwarding secrets", async () => {
  for (const [content, status, type] of [["stderr-limit", 429, "rate_limit_error"], ["structured-denial", 403, "permission_error"]]) {
    const r = await send({ messages: [{ role: "user", content }] })
    expect(r.status).toBe(status)
    const body = await r.json()
    expect(body.error.type).toBe(type)
    expect(body.error.message).not.toContain("test-key")
  }
})
test("a fragmented CLI rate limit survives a trailing startup warning", async () => {
  const r = await send({ messages: [{ role: "user", content: "split-limit" }] })
  expect(r.status).toBe(429)
  expect((await r.json()).error.message).not.toContain("test-key")
})

test("invalid ACP parameters take precedence over ambiguous error text", async () => {
  const r = await send({ messages: [{ role: "user", content: "invalid-option" }] })
  expect(r.status).toBe(400)
})

test("binary documents nested in tool search results retain the omission marker", async () => {
  const { contentParts } = await import("./messages.mjs")
  const document = { type: "document", source: { type: "base64", media_type: "application/pdf", data: "AA==" } }
  const search = { type: "search_result", content: [document] }
  expect(contentParts([search], true).at(-1).text).toContain("Binary tool document omitted")
  expect(() => contentParts([search])).toThrow()
})
test("aborting a pending prompt and cancelling a response body both finish", async () => {
  const saved = process.env.FACTORY_DROID_STREAM_START_MS
  process.env.FACTORY_DROID_STREAM_START_MS = "30"
  try {
    const body = { stream: true, messages: [{ role: "user", content: "wait-until-abort" }] }
    const preAbort = new AbortController()
    setTimeout(() => preAbort.abort(new Error("early cancel")), 10)
    await expect(send(body, preAbort.signal)).rejects.toThrow("early cancel")
    const abort = new AbortController()
    const r = await send(body, abort.signal)
    abort.abort()
    expect(events(await r.text()).at(-1).type).toBe("error")
    const other = await send(body)
    await other.body.cancel()
  } finally {
    if (saved === undefined) delete process.env.FACTORY_DROID_STREAM_START_MS
    else process.env.FACTORY_DROID_STREAM_START_MS = saved
  }
})

test("a Claude Code tool result and trailing instructions reach the same Droid turn", async () => {
  const other = { name: "unrelated", input_schema: { type: "object" } }
  const tools = [report, other], messages = [{ role: "user", content: "tool and steer" }]
  const first = await (await send({ tools, messages })).json()
  const call = first.content[0]
  const user = receipt(call, "real receipt")
  user.content.push({ type: "text", text: "answer in French" })
  messages.push({ role: "assistant", content: first.content }, user,
    { role: "system", content: [{ type: "tool_addition", tool: {} }, { type: "text", text: "use one line" }] })
  const body = { tools: [other, { ...report, cache_control: { type: "ephemeral" } }], messages }
  const reply = await (await send(body)).json()
  expect(reply.content[0].text).toContain('MCP returned {"content":[{"type":"text","text":"real receipt"}],"isError":false}')
  expect(reply.content[0].text).toEndWith("\nuser:\nanswer in French\nsystem:\nuse one line")
  const retry = await (await send(body)).json()
  expect(retry.id).toBe(reply.id)
})

test("updated tool schemas replay with the new manifest", async () => {
  const messages = [{ role: "user", content: "get a report" }]
  const first = await (await send({ tools: [report], messages })).json()
  messages.push({ role: "assistant", content: first.content }, receipt(first.content[0], "schema updated"))
  const other = { name: "replacement", input_schema: { type: "object" } }
  const change = await (await send({ tools: [other], messages })).json()
  expect(change.content.at(-1).text).toContain('"tool_result":')
  expect(change.content.at(-1).text).toContain("schema updated")
  // Finish the original branch.
  expect((await (await send({ tools: [report], messages })).json()).content[0].text).toContain("MCP returned")
})

for (const [mode, cancelled] of [["replay", false], ["resume", false], ["replay", true], ["resume", true], ["decline", true]]) {
  test(`a tool ${cancelled ? "cancelled by Droid" : "abandoned by the client"} accepts one late result (${mode})`, async () => {
    const { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } = await import("node:fs")
    const { tmpdir } = await import("node:os")
    const { basename, join } = await import("node:path")
    const { workspaceReleased } = await import("./acp.mjs")
    const variables = ["FAKE_DROID_RESUME", "FAKE_DROID_WORKSPACE", "XDG_CACHE_HOME", "FACTORY_HOME_OVERRIDE"]
    const before = variables.map(k => process.env[k])
    const root = mkdtempSync(join(tmpdir(), "droid-abandoned-"))
    if (mode !== "replay") process.env.FAKE_DROID_RESUME = mode
    else delete process.env.FAKE_DROID_RESUME
    const marker = join(root, "workspace")
    process.env.FAKE_DROID_WORKSPACE = marker
    process.env.XDG_CACHE_HOME = process.env.FACTORY_HOME_OVERRIDE = root
    const ledger = join(root, "magpie", "factory-droid", "sessions")
    const entries = () => readdirSync(ledger).map(f => JSON.parse(readFileSync(join(ledger, f), "utf8")))
    try {
      const tools = [report], headers = { "x-magpie-session": "late-result" }
      const messages = [{ role: "user", content: cancelled ? "cancel the waiting relay" : "original tool request" }]
      const follow = (user, stream = false) => send({ tools, stream, messages: [...messages, user] }, undefined, headers)
      const first = await (await send({ tools, messages }, undefined, headers)).json()
      expect(first.stop_reason).toBe("tool_use")
      if (cancelled) expect(first.usage).toMatchObject({ input_tokens: 100, output_tokens: 12, cache_read_input_tokens: 50 })
      const call = first.content[0]
      const workspace = readFileSync(marker, "utf8")
      expect(existsSync(workspace)).toBe(true)
      const old = mode !== "replay" && entries().find(e => e.pending?.includes(call.id))
      if (mode !== "replay") expect(old.dir).toBe(basename(workspace))
      messages.push({ role: "assistant", content: first.content })
      if (cancelled) {
        writeFileSync(join(workspace, "cancel-now"), "")
        const end = Date.now() + 3000
        while (existsSync(workspace) && Date.now() < end) await Bun.sleep(10)
      } else {
        const alternate = await follow({ role: "user", content: "Continue without the result." })
        expect((await alternate.json()).stop_reason).toBe("tool_use")
      }
      await workspaceReleased(basename(workspace))
      expect(existsSync(workspace)).toBe(false)

      const attempts = ["first result", "different result"]
      const responses = await Promise.all(attempts.map(value => follow(receipt(call, value), true)))
      expect(responses.map(r => r.status).sort()).toEqual([200, 409])
      const accepted = responses.findIndex(r => r.ok)
      const reader = responses[accepted].body.getReader()
      const [start] = events(new TextDecoder().decode((await reader.read()).value))
      await reader.cancel()
      const answer = await (await follow(receipt(call, attempts[accepted]))).json()
      expect(answer.id).toBe(start.message.id)
      expect(answer.stop_reason).toBe("end_turn")
      expect(answer.content.at(-1).text).toContain(attempts[accepted])
      if (cancelled && old) {
        // Droid wrote 15/7 more while waiting, then ACP returned 9/4 for
        // the next prompt before that prompt's counters reached the disk.
        expect(answer.usage).toEqual({ input_tokens: 24, output_tokens: 11, cache_read_input_tokens: 32 })
      }
      const retry = await (await follow(receipt(call, attempts[accepted]))).json()
      expect(retry.id).toBe(answer.id)
      expect(retry.usage).toEqual({ input_tokens: 0, output_tokens: 0 })
      expect((await follow(receipt(call, "another result"))).status).toBe(409)
      if (mode === "resume") {
        expect(entries().find(e => e.dir === old.dir)).toMatchObject({ id: old.id })
        expect(entries().some(e => e.pending?.includes(call.id))).toBe(false)
      } else {
        expect(answer.content.at(-1).text).toContain('"tool_result":')
      }
    } finally {
      variables.forEach((k, i) => { if (before[i] === undefined) delete process.env[k]; else process.env[k] = before[i] })
      rmSync(root, { recursive: true, force: true })
    }
  }, 10_000)
}

test("a disconnected result is recovered once, with per-step session and cache counters", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const saved = process.env.FACTORY_HOME_OVERRIDE
  const savedStart = process.env.FACTORY_DROID_STREAM_START_MS
  const home = mkdtempSync(join(tmpdir(), "droid-test-home-"))
  try {
    process.env.FACTORY_HOME_OVERRIDE = home
    process.env.FACTORY_DROID_STREAM_START_MS = "20"
    const body = { tools: [report], messages: [{ role: "user", content: "meter steps" }] }
    const first = await (await send(body)).json()
    expect(first.usage).toEqual({ input_tokens: 100, output_tokens: 12, cache_read_input_tokens: 50, cache_creation_input_tokens: 9 })
    body.messages.push({ role: "assistant", content: first.content }, receipt(first.content[0], "returned once"))
    const broken = await send({ ...body, stream: true })
    await broken.body.cancel()
    const retry = await send({ ...body, stream: true })
    const trace = events(await retry.text())
    expect(trace[0].message.id).toBeString()
    expect(trace.at(-2).usage).toEqual({ input_tokens: 10, output_tokens: 3, cache_read_input_tokens: 70 })
    const duplicate = await (await send(body)).json()
    expect(duplicate.id).toBe(trace[0].message.id)
    expect(duplicate.content[0].text).toContain("MCP returned")
    expect(duplicate.usage).toEqual({ input_tokens: 0, output_tokens: 0 })
  } finally {
    if (saved === undefined) delete process.env.FACTORY_HOME_OVERRIDE
    else process.env.FACTORY_HOME_OVERRIDE = saved
    if (savedStart === undefined) delete process.env.FACTORY_DROID_STREAM_START_MS
    else process.env.FACTORY_DROID_STREAM_START_MS = savedStart
    rmSync(home, { recursive: true, force: true })
  }
})

test("the quota card reads the key's regional Factory limits without invoking Droid", async () => {
  const real = globalThis.fetch
  const urls = []
  globalThis.fetch = async (url, init) => {
    urls.push(url)
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer test-key")
    if (urls.length === 1) return Response.json({ region: "eu" })
    return Response.json({ limits: {
      standard: { fiveHour: { usedPercent: 24, windowEnd: 1791763200000 } },
      core: { weekly: { usedPercent: 73 } },
    }, extraUsageBalanceCents: 1250 })
  }
  try {
    const card = await hooks.auth.usage(() => ({ type: "api", key: "test-key" }))
    expect(urls).toEqual(["https://api.factory.ai/api/cli/whoami", "https://api.eu.factory.ai/api/billing/limits"])
    expect(card.windows).toMatchObject([{ name: "5 hours", used: 24, resetsAt: "2026-10-12T00:00:00.000Z" },
      { name: "Droid Core · 7 days", used: 73 }, { name: "Extra usage", display: "$12.50" }])
    await hooks.auth.usage(() => ({ type: "api", key: "test-key" }))
    expect(urls.slice(2)).toEqual(["https://api.eu.factory.ai/api/billing/limits"])
    globalThis.fetch = () => Response.json({}, { status: 401 })
    const expired = await hooks.auth.usage(() => ({ type: "api", key: "invalid" }))
    expect(expired.error).toContain("HTTP 401")
    expect(expired.signIn).toBe("expired")
  } finally { globalThis.fetch = real }
})

test("an interrupted ACP process after delivery can replay only the same receipt", async () => {
  const messages = [{ role: "user", content: "fail after receipt" }]
  const body = { tools: [report], messages }
  const first = await (await send(body)).json()
  messages.push({ role: "assistant", content: first.content }, receipt(first.content[0], "orchid"))
  expect((await send(body)).status).toBe(502)
  const wrong = [...messages.slice(0, -1), receipt(first.content[0], "indigo")]
  expect((await send({ ...body, messages: wrong })).status).toBe(409)
  const restored = await (await send(body)).json()
  expect(restored.content.at(-1).text).toContain("orchid")
  expect(restored.stop_reason).toBe("end_turn")
})

test("older Droid versions replay the receipt and instructions in order", async () => {
  const saved = process.env.FAKE_DROID_NO_STEER
  process.env.FAKE_DROID_NO_STEER = "1"
  try {
    const messages = [{ role: "user", content: "old version" }]
    const body = { tools: [report], messages }
    const first = await (await send(body)).json()
    const user = receipt(first.content[0], "orchid")
    messages.push({ role: "assistant", content: first.content }, user, { role: "developer", content: "uppercase" })
    const end = await (await send(body)).json()
    expect(end.content.at(-1).text).toContain("orchid\ndeveloper:\nuppercase")
    messages.pop()
    // Ensure the liveBatch delivered guard uses a real millisecond lifetime rather than NaN/1ms.
    await Bun.sleep(25)
    const conflict = [...messages.slice(0, -1), receipt(first.content[0], "different")]
    expect((await send({ tools: [report], messages: conflict })).status).toBe(409)
    expect((await (await send(body)).json()).content[0].text).toContain("MCP returned")
  } finally {
    if (saved === undefined) delete process.env.FAKE_DROID_NO_STEER
    else process.env.FAKE_DROID_NO_STEER = saved
  }
})

test("ACP tool timeout without name on tool_call_update stops the waiting process and allows late resume", async () => {
  const { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { basename, join } = await import("node:path")
  const { workspaceReleased } = await import("./acp.mjs")
  const variables = ["FAKE_DROID_RESUME", "FAKE_DROID_WORKSPACE", "XDG_CACHE_HOME", "FACTORY_HOME_OVERRIDE"]
  const before = variables.map(k => process.env[k])
  const root = mkdtempSync(join(tmpdir(), "droid-acp-timeout-"))
  const marker = join(root, "workspace")
  process.env.FAKE_DROID_RESUME = "1"
  process.env.FAKE_DROID_WORKSPACE = marker
  process.env.XDG_CACHE_HOME = process.env.FACTORY_HOME_OVERRIDE = root
  try {
    const tools = [report], headers = { "x-magpie-session": "acp-timeout" }
    const messages = [{ role: "user", content: "acp timeout without name" }]
    const first = await (await send({ tools, messages }, undefined, headers)).json()
    expect(first.stop_reason).toBe("tool_use")
    const call = first.content[0]
    const workspace = readFileSync(marker, "utf8")
    expect(existsSync(workspace)).toBe(true)
    writeFileSync(join(workspace, "timeout-now"), "")
    const end = Date.now() + 3000
    while (existsSync(workspace) && Date.now() < end) await Bun.sleep(10)
    await workspaceReleased(basename(workspace))
    expect(existsSync(workspace)).toBe(false)
    messages.push({ role: "assistant", content: first.content }, receipt(call, "late after timeout"))
    const resumed = await (await send({ tools, messages }, undefined, headers)).json()
    expect(resumed.stop_reason).toBe("end_turn")
    expect(resumed.content.at(-1).text).toContain("late after timeout")
  } finally {
    variables.forEach((k, i) => { if (before[i] === undefined) delete process.env[k]; else process.env[k] = before[i] })
    rmSync(root, { recursive: true, force: true })
  }
}, 10_000)

test("a stale settings file cannot mask ACP usage or charge it twice when disk catches up", async () => {
  const { sessionMeter } = await import("./usage.mjs")
  const { mkdtempSync, mkdirSync, realpathSync, writeFileSync, rmSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const home = mkdtempSync(join(tmpdir(), "droid-usage-"))
  const saved = process.env.FACTORY_HOME_OVERRIDE
  process.env.FACTORY_HOME_OVERRIDE = home
  try {
    const dir = join(home, ".factory", "sessions", realpathSync(home).replace(/[\\/:]/g, "-"))
    mkdirSync(dir, { recursive: true })
    const write = (inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens) =>
      writeFileSync(join(dir, "s.settings.json"), JSON.stringify({ tokenUsage: { inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens } }))
    const meter = sessionMeter(home, "s")
    write(12, 3)
    meter.begin()
    expect(await meter.read()).toMatchObject({ inputTokens: 12, outputTokens: 3 })
    meter.begin()
    expect(await meter.read({ inputTokens: 7, outputTokens: 4 })).toMatchObject({ inputTokens: 7, outputTokens: 4 })
    write(19, 7)
    expect(await meter.read({ inputTokens: 7, outputTokens: 4 })).toMatchObject({ inputTokens: 0, outputTokens: 0 })
    meter.begin()
    setTimeout(() => write(24, 9), 25)
    expect(await meter.read()).toMatchObject({ inputTokens: 5, outputTokens: 2 })
    // ACP supplies input and output immediately, while only the delayed
    // settings file has the cache usage for this prompt.
    meter.begin()
    const delayed = Bun.sleep(25).then(() => write(31, 13, 70, 9))
    const current = await meter.read({ inputTokens: 7, outputTokens: 4 })
    await delayed
    expect(current).toEqual({
      inputTokens: 7, outputTokens: 4, cacheReadTokens: 70, cacheCreationTokens: 9,
    })
    meter.begin()
    expect(await meter.read({ inputTokens: 4, outputTokens: 2, cachedReadTokens: 0, cachedWriteTokens: 0 })).toEqual({
      inputTokens: 4, outputTokens: 2, cacheReadTokens: 0, cacheCreationTokens: 0,
    })
    // An earlier step's late cache counters do not complete the current step.
    meter.begin()
    write(35, 15, 80, 10)
    const finished = Bun.sleep(25).then(() => write(42, 19, 110, 16))
    const next = await meter.read({ inputTokens: 7, outputTokens: 4 })
    await finished
    expect(next).toEqual({ inputTokens: 7, outputTokens: 4, cacheReadTokens: 40, cacheCreationTokens: 7 })
    expect(meter.snapshot()).toEqual({ inputTokens: 42, outputTokens: 19, cacheReadTokens: 110, cacheCreationTokens: 16 })
    meter.begin()
    write("48", 21, 111, 16)
    const corrected = Bun.sleep(25).then(() => write(48, 21, 141, 20))
    const validated = await meter.read({ inputTokens: 6, outputTokens: 2 })
    await corrected
    expect(validated).toEqual({ inputTokens: 6, outputTokens: 2, cacheReadTokens: 31, cacheCreationTokens: 4 })
  } finally {
    if (saved === undefined) delete process.env.FACTORY_HOME_OVERRIDE
    else process.env.FACTORY_HOME_OVERRIDE = saved
    rmSync(home, { recursive: true, force: true })
  }
})

test("parallel calls accept reversed results with preceding instructions and reject partial or duplicate results", async () => {
  const tools = [report], messages = [{ role: "user", content: "parallel tools" }]
  const trace = events(await (await send({ tools, messages, stream: true })).text())
  const calls = trace.filter(e => e.content_block?.type === "tool_use").map(e => ({
    ...e.content_block, input: JSON.parse(trace.find(t => t.index === e.index && t.delta?.type === "input_json_delta").delta.partial_json),
  }))
  expect(calls).toHaveLength(2)
  const blocks = calls.map(c => receipt(c, c.input.word).content[0]).reverse()
  const follow = content => send({ tools, messages: [...messages, { role: "assistant", content: calls }, { role: "user", content }] })
  expect((await follow(blocks.slice(1))).status).toBe(400)
  expect((await follow([blocks[0], blocks[0]])).status).toBe(400)
  const result = await (await follow([{ type: "text", text: "answer briefly" }, ...blocks])).json()
  expect(result.content[0].text).toContain('MCP returned {"content":[{"type":"text","text":"lime"},{"type":"text","text":"pear"}]}')
  expect(result.content[0].text).toContain("answer briefly")
})

test("changing the model or header effort reuses the live session, and prefill stays in the current turn", async () => {
  const headers = { "x-magpie-session": "switch-prefill" }
  const messages = [{ role: "user", content: "remember this old input" }]
  const first = await (await send({ model: "old", system: "You are powered by the model old.", messages }, undefined, headers)).json()
  messages.push({ role: "assistant", content: first.content }, { role: "user", content: "check effort" })
  const system = "You are powered by the model fake."
  const next = await (await send({ system, messages, output_config: { effort: "high" } }, undefined, { ...headers, "x-magpie-effort": "low" })).json()
  expect(next.content.at(-1).text).toBe("fake:\nSystem instructions:\nYou are powered by the model fake.\nuser:\ncheck effort")
  messages.push({ role: "assistant", content: next.content }, { role: "user", content: "write" }, { role: "assistant", content: "Once upon" })
  const prefilled = await (await send({ system, messages }, undefined, { ...headers, "x-magpie-effort": "low" })).json()
  expect(prefilled.content.at(-1).text).toContain("Return only the continuation.\nOnce upon")
  messages.push({ role: "assistant", content: prefilled.content }, { role: "user", content: "finish" })
  expect((await (await send({ system, messages }, undefined, { ...headers, "x-magpie-effort": "low" })).json()).content.at(-1).text).toBe("fake:\nuser:\nfinish")
})

test("replay keeps instructions, latest user input and tool pairs together", async () => {
  const { prepare, replayPrompt } = await import("./messages.mjs")
  const prior = process.env.FACTORY_DROID_REPLAY_BYTES
  try {
    process.env.FACTORY_DROID_REPLAY_BYTES = "125"
    const b = { model: "fake", system: "policy", messages: [
      { role: "user", content: "old".repeat(100) }, { role: "developer", content: "keep me" },
      { role: "assistant", content: "past" }, { role: "user", content: "current" },
      { role: "assistant", content: [{ type: "tool_use", id: "t", name: "read", input: {} }] }, receipt({ id: "t" }, "result"),
    ] }
    const replay = replayPrompt(b, prepare(b)).map(p => p.text).join("")
    for (const word of ["policy", "omitted", "keep me", "current", "tool_use", "tool_result", "result"]) expect(replay).toContain(word)
    expect(replay).not.toContain("oldold")
  } finally {
    if (prior === undefined) delete process.env.FACTORY_DROID_REPLAY_BYTES
    else process.env.FACTORY_DROID_REPLAY_BYTES = prior
  }
})

test("a replay never splits a batch when user instructions surround or separate its results", async () => {
  const { prepare, replayPrompt } = await import("./messages.mjs")
  const prior = process.env.FACTORY_DROID_REPLAY_BYTES
  try {
    process.env.FACTORY_DROID_REPLAY_BYTES = "160"
    const calls = ["a", "b"].map(id => ({ type: "tool_use", id, name: "report", input: {} }))
    const messages = [
      { role: "user", content: "old".repeat(100) }, { role: "assistant", content: "old answer" },
      { role: "user", content: "current request" }, { role: "assistant", content: calls },
    ]
    const results = [receipt(calls[1], "large result " + "x".repeat(256)), receipt(calls[0], "last result")]
    for (const index of [0, 1, 2]) {
      const tail = results.toSpliced(index, 0, { role: "user", content: "summarize" })
      const body = { model: "fake", messages: [...messages, ...tail] }
      const replay = replayPrompt(body, prepare(body)).map(p => p.text).join("")
      expect(replay).toContain("omitted")
      expect(replay).not.toContain("old answer")
      expect(replay).toEndWith(prepare({ ...body, messages: body.messages.slice(2) }).prompt.map(p => p.text).join(""))
    }
  } finally {
    if (prior === undefined) delete process.env.FACTORY_DROID_REPLAY_BYTES
    else process.env.FACTORY_DROID_REPLAY_BYTES = prior
  }
})

test("an abandoned tool cannot displace the next task when replay omits several ranges", async () => {
  const { prepare, replayPrompt } = await import("./messages.mjs")
  const prior = process.env.FACTORY_DROID_REPLAY_BYTES
  try {
    process.env.FACTORY_DROID_REPLAY_BYTES = "330"
    const use = id => ({ role: "assistant", content: [{ type: "tool_use", id, name: "read", input: {} }] })
    const body = { model: "fake", messages: [
      { role: "user", content: "discarded task" }, use("abandoned"),
      { role: "user", content: "new task" }, use("early"), receipt({ id: "early" }, "x".repeat(500)),
      use("last"), receipt({ id: "last" }, "latest result"),
    ] }
    const replay = replayPrompt(body, prepare(body)).map(p => p.text).join("")
    expect(replay).toMatch(/omitted.*new task.*omitted.*latest result/s)
    expect(replay).not.toContain("discarded task")
    expect(replay).not.toContain("early")
    expect(Buffer.byteLength(replay)).toBeLessThanOrEqual(330)
    const plain = { model: "fake", messages: [{ role: "user", content: "x".repeat(500) }, { role: "user", content: "new task" }] }
    const trimmed = replayPrompt(plain, prepare(plain)).map(p => p.text).join("")
    expect(trimmed).toMatch(/omitted.*new task/s)
    expect(Buffer.byteLength(trimmed)).toBeLessThanOrEqual(330)
  } finally {
    if (prior === undefined) delete process.env.FACTORY_DROID_REPLAY_BYTES
    else process.env.FACTORY_DROID_REPLAY_BYTES = prior
  }
})

test("replay never replaces a gap shorter than the omission note", async () => {
  const { prepare, replayPrompt } = await import("./messages.mjs")
  const prior = process.env.FACTORY_DROID_REPLAY_BYTES
  try {
    process.env.FACTORY_DROID_REPLAY_BYTES = "100"
    const tiny = { model: "fake", messages: [
      { role: "user", content: "hi" }, { role: "assistant", content: "ok" },
      { role: "user", content: "x".repeat(120) },
    ] }
    const preparedTiny = prepare(tiny)
    const kept = replayPrompt(tiny, preparedTiny).map(p => p.text).join("")
    expect(kept).toBe(preparedTiny.prompt.map(p => p.text).join(""))
    expect(kept).not.toContain("omitted")

    const mixed = { model: "fake", messages: [
      { role: "user", content: "hi" }, { role: "developer", content: "keep rule" }, { role: "assistant", content: "ok" },
      { role: "user", content: "y".repeat(300) }, { role: "assistant", content: "done" },
      { role: "user", content: "current" },
    ] }
    const mixedReplay = replayPrompt(mixed, prepare(mixed)).map(p => p.text).join("")
    expect(mixedReplay).toContain("\nuser:\nhi")
    expect(mixedReplay).toContain("keep rule")
    expect(mixedReplay).toMatch(/keep rule.*omitted.*current/s)
    expect(mixedReplay).not.toContain("yyyy")
    expect(Buffer.byteLength(mixedReplay)).toBeLessThan(Buffer.byteLength(prepare(mixed).prompt.map(p => p.text).join("")))
  } finally {
    if (prior === undefined) delete process.env.FACTORY_DROID_REPLAY_BYTES
    else process.env.FACTORY_DROID_REPLAY_BYTES = prior
  }
})

test("one long tool loop keeps its goal, instructions and latest complete batches", async () => {
  const { prepare, replayPrompt } = await import("./messages.mjs")
  const prior = process.env.FACTORY_DROID_REPLAY_BYTES
  try {
    process.env.FACTORY_DROID_REPLAY_BYTES = "680"
    const messages = [{ role: "user", content: "original task" }]
    for (let i = 0; i < 12; i++) {
      const calls = ["a", "b"].map(name => ({ type: "tool_use", id: name + i, name, input: {} }))
      messages.push({ role: "assistant", content: calls }, receipt(calls[0], "first " + i), receipt(calls[1], "second " + i))
      if (i === 5) messages.push({ role: "developer", content: "still required" })
    }
    const body = { model: "fake", messages }
    const replay = replayPrompt(body, prepare(body)).map(p => p.text).join("")
    expect(Buffer.byteLength(replay)).toBeLessThanOrEqual(680)
    expect(replay).toMatch(/original task.*omitted.*still required.*first 10.*second 10.*first 11.*second 11/s)
    expect(replay).not.toContain("first 0")
    expect(replay.match(/"tool_result"/g)).toHaveLength(4)
  } finally {
    if (prior === undefined) delete process.env.FACTORY_DROID_REPLAY_BYTES
    else process.env.FACTORY_DROID_REPLAY_BYTES = prior
  }
})

test("a pre-delivery failure leaves the tool result available for a corrected retry", async () => {
  const call = { type: "tool_use", id: "before-delivery", name: report.name, input: {} }
  const messages = [{ role: "user", content: "previous call" }, { role: "assistant", content: [call] }, receipt(call, "done")]
  const body = { messages, tools: [report] }
  const before = process.env.FACTORY_DROID_BIN
  try {
    process.env.FACTORY_DROID_BIN = "/does/not/exist/droid"
    expect((await send(body, undefined, { "idempotency-key": "unavailable" })).status).toBe(503)
  } finally { process.env.FACTORY_DROID_BIN = before }
  expect((await send(body, undefined, { "idempotency-key": "corrected" })).status).toBe(200)
  expect((await send(body, undefined, { "idempotency-key": "conflict" })).status).toBe(409)
})

test("client tool names survive MCP qualification and empty results include text", async () => {
  for (const name of ["mcp__" + "x".repeat(59), "legacy.name:lookup"]) {
    const tools = [{ ...report, name }]
    const messages = [{ role: "user", content: "check qualified names" }]
    const first = await (await send({ tools, messages })).json()
    expect(first.content?.[0]?.name).toBe(name)
    messages.push({ role: "assistant", content: first.content }, receipt(first.content[0], []))
    const answer = await (await send({ tools, messages })).json()
    expect(answer.content[0].text).toContain('{"type":"text","text":""}')
  }
  expect((await send({ tools: [report, report] })).status).toBe(400)
})

test("streaming reply digests match full transcripts across escaped text, split Unicode and tools", async () => {
  const { captureReply, history } = await import("./history.mjs")
  const messages = [{ role: "user", content: [{ type: "text", text: "hello", cache_control: { type: "ephemeral" } }] }]
  const tools = [{ type: "tool_use", id: "t1", name: "show", input: { b: "x", a: 1 } },
    { type: "tool_use", id: "t2", name: "show", input: {} }]
  const first = "x".repeat(512_000)
  const reply = captureReply(messages)
  reply.append("text", first)
  expect(reply.retryBlocks()).toHaveLength(1)
  expect(reply.retryBlocks(tools)).toBeUndefined()
  reply.append("text", "\uD83D")
  expect(reply.retryBlocks()).toBeUndefined()
  reply.append("text", "\uDE00\n\"\\\t")
  reply.append("thinking", "not part of the digest")
  reply.append("text", "next\uD800")
  const content = [{ type: "text", text: first + "\uD83D\uDE00\n\"\\\t" }, { type: "text", text: "next\uD800" }, ...tools]
  expect(reply.history(tools)).toBe(history([...messages, { role: "assistant", content }]))

  const historyOpts = {
    workDir: "/tmp/demo-work",
    schemas: new Map([["Edit", { type: "object", properties: { word: { type: "string" }, replace_all: { type: "boolean", default: false } } }]]),
  }
  const normalizedTools = [{ type: "tool_use", id: "e1", name: "Edit", input: { word: "lime" } }]
  const echoedTools = [{ type: "tool_use", id: "e1", name: "Edit", input: { word: "lime", replace_all: false } }]
  const normalizedReply = captureReply(messages, historyOpts)
  normalizedReply.append("text", first)
  normalizedReply.append("text", "tail")
  const normContent = [{ type: "text", text: first + "tail" }, ...echoedTools]
  expect(normalizedReply.history(normalizedTools)).toBe(history([...messages, { role: "assistant", content: normContent }], historyOpts))
})

test("an oversized SSE response still matches its live continuation", async () => {
  const headers = { "x-magpie-session": "oversized-stream" }
  const messages = [{ role: "user", content: "oversized text" }]
  const response = await send({ stream: true, messages }, undefined, headers)
  const text = events(await response.text()).map(e => e.delta?.text).join("")
  expect(text.length).toBeGreaterThan(512_000)
  messages.push({ role: "assistant", content: text }, { role: "user", content: "continue" })
  const next = await (await send({ messages }, undefined, headers)).json()
  expect(next.content.at(-1).text).toBe("fake:\nuser:\ncontinue")
})

test("oversized thinking skips retry caching without breaking a pending tool", async () => {
  const headers = { "x-magpie-session": "long-thinking" }
  const messages = [{ role: "user", content: "oversized thinking" }]
  const submit = () => send({ tools: [report], messages }, undefined, headers)
  const first = await (await submit()).json()
  expect(first.content[0].thinking.length).toBeGreaterThan(512_000)
  expect((await submit()).status).toBe(409)
  messages.push({ role: "assistant", content: first.content }, receipt(first.content[1], "continued"))
  expect((await (await submit()).json()).content[0].text).toContain("MCP returned")
})

test("quota routing follows the verified Factory pools, standard_only and prepaid extra usage", async () => {
  const { _internal } = await import("../factory/index.mjs")
  const { models } = await import("./sync-models.mjs")
  const { readFileSync } = await import("node:fs")
  expect(JSON.parse(readFileSync(new URL("./model-data.json", import.meta.url)))).toEqual(models)
  const { accountQuota } = await import("./quota.mjs")
  const real = globalThis.fetch
  try {
    const limits = { standard: { weekly: { usedPercent: 100 } }, core: { weekly: { usedPercent: 10 } } }
    for (const extraUsageAllowed of [false, true]) {
      globalThis.fetch = async () => Response.json({ limits, extraUsageAllowed, extraUsageBalanceCents: 100 })
      const { windows } = await accountQuota("for-test", "us")
      expect(windows[0].notModels).toEqual(_internal.CORE)
      expect(windows[0].models).toBeUndefined()
      expect(windows[1].models).toEqual(_internal.CORE)
      expect(windows.slice(0, 2).map(w => !!w.aside)).toEqual([extraUsageAllowed, extraUsageAllowed])
    }
    globalThis.fetch = async () => Response.json({ limits, extraUsageAllowed: true, extraUsageBalanceCents: 100 })
    const { windows } = await accountQuota("for-test", "us", { standardOnly: true })
    expect(windows[0].models).toBeUndefined()
    expect(windows[0].notModels).toBeUndefined()
    expect(windows[0].aside).toBeUndefined()
    expect(windows[1].aside).toBe(true)
    expect(windows[1].models).toEqual(_internal.CORE)
  } finally { globalThis.fetch = real }
})

test("image output failures hide local paths and size must be a string", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const before = process.env.FACTORY_HOME_OVERRIDE
  const home = mkdtempSync(join(tmpdir(), "droid-missing-"))
  try {
    process.env.FACTORY_HOME_OVERRIDE = home
    const uri = opts.baseURL + "/images/generations"
    const image = size => opts.fetch(uri, { body: JSON.stringify({ model: "droid-image", prompt: "missing output", size }) })
    const missing = await image("auto")
    expect(missing.status).toBe(502)
    const message = (await missing.json()).error.message
    expect(message).not.toContain("private-missing-file.png")
    expect(message).not.toContain(home)
    expect((await image({ width: 80 })).status).toBe(400)
    const form = new FormData()
    form.set("model", "droid-image")
    form.set("prompt", "test")
    form.set("size", new Blob(["bad"]), "size.txt")
    expect((await opts.fetch(uri, { body: form })).status).toBe(400)
  } finally {
    if (before === undefined) delete process.env.FACTORY_HOME_OVERRIDE
    else process.env.FACTORY_HOME_OVERRIDE = before
    rmSync(home, { recursive: true, force: true })
  }
})

test("Magpie search returns native sources and multipart image edits return generated bytes", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const before = process.env.FACTORY_HOME_OVERRIDE
  const home = mkdtempSync(join(tmpdir(), "droid-output-"))
  try {
    process.env.FACTORY_HOME_OVERRIDE = home
    expect(await hooks.search.droid.execute({ query: "native search", count: 1 }, { getAuth: () => ({ type: "api", key: "test-key" }) }))
      .toEqual([{ title: "First result", url: "https://example.org/one", text: "First snippet." }])
    const form = new FormData()
    form.set("model", "droid-image")
    form.set("prompt", "edit")
    form.set("image", new Blob([Buffer.from("89504e470d0a1a0a00", "hex")], { type: "image/png" }), "ref.png")
    const uri = opts.baseURL + "/images/edits"
    const multipart = new Request(uri, { method: "POST", body: form })
    multipart.headers.set("content-type", multipart.headers.get("content-type").replace("multipart/form-data", "Multipart/Form-Data"))
    const edit = await opts.fetch(multipart)
    expect(edit.status).toBe(200)
    expect((await edit.json()).data[0].b64_json).toBe("iVBORw0KGgoA")
    expect((await opts.fetch(uri, { body: JSON.stringify({ model: "droid-image", prompt: "edit" }) })).status).toBe(400)
    const images = (prompt, n = 1) => opts.fetch(opts.baseURL + "/images/generations", { body: JSON.stringify({ model: "droid-image", prompt, n }) })
    const pair = await images("pair of images with webp output", 2)
    expect((await pair.json()).data).toEqual(Array(2).fill({ b64_json: "UklGRgQAAABXRUJQ" }))
    if (process.platform !== "win32") expect((await images("symlink output")).status).toBe(502)
    const image = "data:image/png;base64,iVBORw0KGgo_"
    expect((await opts.fetch(uri, { body: JSON.stringify({ model: "droid-image", prompt: "edit", image }) })).status).toBe(400)
  } finally {
    if (before === undefined) delete process.env.FACTORY_HOME_OVERRIDE
    else process.env.FACTORY_HOME_OVERRIDE = before
    rmSync(home, { recursive: true, force: true })
  }
})

test("checkpoint validation tolerates small clock corrections and rejects unsafe directories", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const { takeCheckpoint } = await import("./checkpoint.mjs")
  const before = process.env.XDG_CACHE_HOME
  const root = mkdtempSync(join(tmpdir(), "droid-skew-"))
  process.env.XDG_CACHE_HOME = root
  try {
    const path = join(root, "magpie", "factory-droid", "sessions")
    mkdirSync(path, { recursive: true })
    const check = (skew, dir = "magpie-factory-droid-1_2-aB") => {
      writeFileSync(join(path, "entry.json"), JSON.stringify({
        at: Date.now() + skew, id: "s", selection: { model: "fake" }, server: "mp12345678", dir,
        usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 },
      }))
      return takeCheckpoint("entry")
    }
    expect(check(1000)?.id).toBe("s")
    expect(check(60000)).toBeUndefined()
    expect(check(0, "magpie-factory-droid-../bad")).toBeUndefined()
  } finally {
    if (before === undefined) delete process.env.XDG_CACHE_HOME
    else process.env.XDG_CACHE_HOME = before
    rmSync(root, { recursive: true, force: true })
  }
})

test("an evicted session with oversized text resumes once with only the new prompt", async () => {
  const { mkdtempSync, readdirSync, readFileSync, rmSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const vars = ["FAKE_DROID_RESUME", "XDG_CACHE_HOME", "FACTORY_DROID_MAX_SESSIONS"]
  const saved = vars.map(k => process.env[k])
  const cache = mkdtempSync(join(tmpdir(), "droid-checkpoint-"))
  process.env.XDG_CACHE_HOME = cache
  process.env.FAKE_DROID_RESUME = "1"
  process.env.FACTORY_DROID_MAX_SESSIONS = "8"
  try {
    const headers = { "x-magpie-session": "durable-session" }
    const messages = [{ role: "user", content: "old original question with oversized text" }]
    const first = await (await send({ messages }, undefined, headers)).json()
    expect(first.content.at(-1).text.length).toBeGreaterThan(512_000)
    const dir = join(cache, "magpie", "factory-droid", "sessions")
    const [file] = readdirSync(dir).filter(f => /^[0-9a-f]{64}\.json$/.test(f))
    const stored = readFileSync(join(dir, file), "utf8")
    expect(stored).not.toContain("old original question")
    expect(stored).not.toContain("test-key")
    for (let i = 0; i < 9; i++) await (await send({}, undefined, { "x-magpie-session": "eviction-" + i })).json()
    messages.push({ role: "assistant", content: first.content }, { role: "user", content: "after resume" })
    const next = await (await send({ messages }, undefined, headers)).json()
    expect(next.content.at(-1).text).toBe("fake:\nuser:\nafter resume")
    expect(readdirSync(dir)).not.toContain(file)
  } finally {
    vars.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i] })
    rmSync(cache, { recursive: true, force: true })
  }
})

test("an evicted tool call resumes its native session with the completed result", async () => {
  const { mkdtempSync, readdirSync, readFileSync, rmSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const variables = ["FAKE_DROID_RESUME", "XDG_CACHE_HOME", "FACTORY_HOME_OVERRIDE", "FACTORY_DROID_MAX_SESSIONS"]
  const before = variables.map(k => process.env[k])
  const root = mkdtempSync(join(tmpdir(), "droid-held-checkpoint-"))
  process.env.FAKE_DROID_RESUME = "1"
  process.env.XDG_CACHE_HOME = process.env.FACTORY_HOME_OVERRIDE = root
  process.env.FACTORY_DROID_MAX_SESSIONS = "8"
  const parked = []
  const ledger = join(root, "magpie", "factory-droid", "sessions")
  const entries = () => readdirSync(ledger).filter(f => /^[0-9a-f]{64}\.json$/.test(f)).map(f => JSON.parse(readFileSync(join(ledger, f))))
  try {
    for (let i = 0; i < 9; i++) {
      const messages = [{ role: "user", content: "tool task " + i }]
      const headers = { "x-magpie-session": "held-" + i }
      const first = await (await send({ tools: [report], messages }, undefined, headers)).json()
      messages.push({ role: "assistant", content: first.content }, receipt(first.content[0], "violet"))
      parked.push({ messages, headers, id: first.content[0].id })
    }
    const { messages, headers, id } = parked[0]
    const old = entries().find(e => e.pending?.includes(id))
    const next = await (await send({ tools: [report], messages }, undefined, headers)).json()
    expect(next.stop_reason).toBe("end_turn")
    expect(next.content.at(-1).text).toContain("violet")
    expect(entries().find(e => e.dir === old.dir)).toMatchObject({ id: old.id })
    expect(entries().some(e => e.pending?.includes(id))).toBe(false)
  } finally {
    variables.forEach((k, i) => { if (before[i] === undefined) delete process.env[k]; else process.env[k] = before[i] })
    rmSync(root, { recursive: true, force: true })
  }
})

test("native image calls use exactly the references submitted with this request", async () => {
  const { spawnSync } = await import("node:child_process")
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const root = mkdtempSync(join(tmpdir(), "droid-image-input-"))
  const manifest = join(root, "references.json")
  try {
    const selected = join(root, "reference-1.png")
    writeFileSync(manifest, JSON.stringify([selected]))
    const hook = fileURLToPath(new URL("./image-guard.mjs", import.meta.url))
    const check = (references, extra) => spawnSync(process.execPath, [hook, manifest], {
      input: JSON.stringify({ tool_input: { prompt: "edit", references, ...extra } }),
    }).status
    expect(check([selected])).toBe(0)
    expect(check([selected], { path: "other.png" })).toBe(2)
    expect(check([selected], { size: { path: "other.png" } })).toBe(2)
    expect(check([])).toBe(2)
    expect(check([join(root, "other.png")])).toBe(2)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test("API-key runs isolate HOME and strip MAGPIE_* and FACTORY_REQUIRE_FOLDER_TRUST", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs")
  const { homedir, tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const vars = ["XDG_CACHE_HOME", "FACTORY_HOME_OVERRIDE", "MAGPIE_SECRET", "FACTORY_REQUIRE_FOLDER_TRUST"]
  const saved = vars.map(k => process.env[k])
  const cache = mkdtempSync(join(tmpdir(), "droid-iso-home-"))
  process.env.XDG_CACHE_HOME = cache
  delete process.env.FACTORY_HOME_OVERRIDE
  process.env.MAGPIE_SECRET = "should-not-leak"
  process.env.FACTORY_REQUIRE_FOLDER_TRUST = "1"
  try {
    const r = await send({ messages: [{ role: "user", content: "env-probe" }] })
    expect(r.status).toBe(200)
    const info = JSON.parse((await r.json()).content[0].text)
    expect(info.home).toStartWith(join(cache, "magpie", "factory-droid", "homes"))
    expect(info.home).not.toBe(homedir())
    expect(info.factoryHome).toBe(info.home)
    expect(info.magpieSecret).toBeNull()
    expect(info.folderTrust).toBeNull()
  } finally {
    vars.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i] })
    rmSync(cache, { recursive: true, force: true })
  }
})

test("session GC prunes expired bridge sessions without touching user sessions or live checkpoints", async () => {
  const { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const { pruneSessions, recordSession, saveCheckpoint } = await import("./checkpoint.mjs")
  const { sweepStaleWorkspaces } = await import("./acp.mjs")
  const saved = process.env.XDG_CACHE_HOME
  const root = mkdtempSync(join(tmpdir(), "droid-gc-"))
  process.env.XDG_CACHE_HOME = root
  try {
    const sessions = join(root, ".factory", "sessions")
    const expiredSlug = "-tmp-magpie-factory-droid-old123"
    const busySlug = "-tmp-magpie-factory-droid-busy12"
    const heldSlug = "-tmp-magpie-factory-droid-held12"
    const userSlug = "-Users-alice-myproject"
    const now = Date.now()
    for (const slug of [expiredSlug, busySlug, heldSlug, userSlug]) {
      mkdirSync(join(sessions, slug), { recursive: true })
      writeFileSync(join(sessions, slug, "s.jsonl"), "{}\n")
      const age = slug === busySlug ? 0 : 48 * 3600_000
      const when = new Date(now - age)
      utimesSync(join(sessions, slug), when, when)
    }
    recordSession(root, expiredSlug, now - 48 * 3600_000)
    recordSession(root, busySlug, now - 48 * 3600_000)
    recordSession(root, heldSlug, now - 48 * 3600_000)
    recordSession(root, userSlug, now - 48 * 3600_000)
    saveCheckpoint("a".repeat(64), { id: "s", dir: "magpie-factory-droid-held12", server: "mp12345678", home: root,
      selection: { model: "fake" }, usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 } })
    expect(pruneSessions({ minGapMs: 0, now })).toBe(1)
    expect(existsSync(join(sessions, expiredSlug))).toBe(false)
    expect(existsSync(join(sessions, busySlug))).toBe(true)
    expect(existsSync(join(sessions, heldSlug))).toBe(true)
    expect(existsSync(join(sessions, userSlug))).toBe(true)
    // A skipped directory keeps its ledger record and is pruned once its mtime ages past cutoff.
    expect(pruneSessions({ minGapMs: 0, now: now + 48 * 3600_000 })).toBe(2)
    expect(existsSync(join(sessions, busySlug))).toBe(false)
    expect(existsSync(join(sessions, heldSlug))).toBe(false)
    expect(existsSync(join(sessions, userSlug))).toBe(true)

    const scratch = mkdtempSync(join(tmpdir(), "droid-sweep-"))
    try {
      const dead = join(scratch, "magpie-factory-droid-dead01")
      const deadProbe = join(scratch, "magpie-droid-probe-dead02")
      const live = join(scratch, "magpie-factory-droid-live01")
      const unownedBackup = join(scratch, "magpie-factory-droid-backup")
      const unownedProbe = join(scratch, "magpie-droid-probe-notes")
      const unownedSix = join(scratch, "magpie-factory-droid-abc123")
      for (const d of [dead, deadProbe, live, unownedBackup, unownedProbe, unownedSix]) mkdirSync(d)
      writeFileSync(join(dead, "owner.json"), JSON.stringify({ kind: "factory-droid-workspace", version: 1, server: "mp12345678", host: 999999999, child: 999999998 }))
      writeFileSync(join(deadProbe, "owner.json"), JSON.stringify({ kind: "factory-droid-probe", version: 1, host: 999999999, child: 999999998 }))
      writeFileSync(join(live, "owner.json"), JSON.stringify({ kind: "factory-droid-workspace", version: 1, server: "mp12345678", host: process.pid, child: process.pid }))
      const ancient = new Date(now - 72 * 3600_000)
      for (const d of [unownedBackup, unownedProbe, unownedSix]) utimesSync(d, ancient, ancient)
      expect(sweepStaleWorkspaces(scratch)).toBe(2)
      expect(existsSync(dead)).toBe(false)
      expect(existsSync(deadProbe)).toBe(false)
      expect(existsSync(live)).toBe(true)
      expect(existsSync(unownedBackup)).toBe(true)
      expect(existsSync(unownedProbe)).toBe(true)
      expect(existsSync(unownedSix)).toBe(true)
    } finally { rmSync(scratch, { recursive: true, force: true }) }
  } finally {
    if (saved === undefined) delete process.env.XDG_CACHE_HOME
    else process.env.XDG_CACHE_HOME = saved
    rmSync(root, { recursive: true, force: true })
  }
})

test("concurrent session registrations never drop records and stateless tool turns clean up their session dir", async () => {
  const { existsSync, mkdtempSync, readdirSync, rmSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const { spawn } = await import("node:child_process")
  const savedCache = process.env.XDG_CACHE_HOME
  const savedHome = process.env.FACTORY_HOME_OVERRIDE
  const root = mkdtempSync(join(tmpdir(), "droid-concurrent-gc-"))
  process.env.XDG_CACHE_HOME = root
  process.env.FACTORY_HOME_OVERRIDE = root
  try {
    const checkpointUrl = new URL("./checkpoint.mjs", import.meta.url).href
    const worker = prefix => new Promise((resolve, reject) => {
      const code = `import { recordSession } from ${JSON.stringify(checkpointUrl)}; for (let i = 0; i < 60; i++) recordSession(${JSON.stringify(root)}, "-tmp-magpie-factory-droid-" + ${JSON.stringify(prefix)} + String(i).padStart(4, "0"));`
      const child = spawn(process.execPath, ["-e", code], { env: { ...process.env, XDG_CACHE_HOME: root } })
      child.on("error", reject)
      child.once("close", c => c === 0 ? resolve() : reject(new Error("worker exit " + c)))
    })
    await Promise.all([worker("aA"), worker("bB")])
    const records = readdirSync(join(root, "magpie", "factory-droid", "made-sessions")).filter(f => f.endsWith(".json"))
    expect(records).toHaveLength(120)

    const body = { tools: [report], messages: [{ role: "user", content: "meter steps" }] }
    const first = await (await send(body)).json()
    body.messages.push({ role: "assistant", content: first.content }, receipt(first.content[0], "done"))
    const second = await (await send(body)).json()
    expect(second.stop_reason).toBe("end_turn")
    await Bun.sleep(100)
    const sessionsDir = join(root, ".factory", "sessions")
    expect(existsSync(sessionsDir) ? readdirSync(sessionsDir) : []).toEqual([])
  } finally {
    if (savedCache === undefined) delete process.env.XDG_CACHE_HOME
    else process.env.XDG_CACHE_HOME = savedCache
    if (savedHome === undefined) delete process.env.FACTORY_HOME_OVERRIDE
    else process.env.FACTORY_HOME_OVERRIDE = savedHome
    rmSync(root, { recursive: true, force: true })
  }
}, 10_000)

test("client default-filled tool inputs keep live continuation and still block conflicting results with 409", async () => {
  const editTool = {
    name: "Edit",
    input_schema: {
      type: "object",
      properties: { word: { type: "string" }, replace_all: { type: "boolean", default: false } },
      required: ["word"],
    },
  }
  const headers = { "x-magpie-session": "edit-defaults" }
  const messages = [{ role: "user", content: "call edit" }]
  const first = await (await send({ tools: [editTool], messages }, undefined, headers)).json()
  expect(first.stop_reason).toBe("tool_use")
  const emitted = first.content[0]
  expect(emitted.input).toEqual({ word: "lime" })
  const withDefault = { ...emitted, input: { ...emitted.input, replace_all: false } }
  const next = await send({
    tools: [editTool],
    messages: [...messages, { role: "assistant", content: [withDefault] }, receipt(emitted, "applied")],
  }, undefined, headers)
  expect(next.status).toBe(200)
  const answered = await next.json()
  // Live continuation returns MCP result directly rather than replaying history.
  expect(answered.content[0].text).toContain("MCP returned")
  // Submitting a conflicting result using the original args (without replace_all) must return 409.
  const conflict = await send({
    tools: [editTool],
    messages: [...messages, { role: "assistant", content: [emitted] }, receipt(emitted, "conflicting")],
  }, undefined, headers)
  expect(conflict.status).toBe(409)
  // Follow-up in the same session carrying the default-filled Edit still reuses the live session
  // (fake-droid calls Edit again only when the turn is NOT replaying prior tool_result text).
  const follow = await (await send({
    tools: [editTool],
    messages: [...messages, { role: "assistant", content: [withDefault] }, receipt(emitted, "applied"),
      { role: "assistant", content: answered.content }, { role: "user", content: "next step" }],
  }, undefined, headers)).json()
  expect(follow.stop_reason).toBe("tool_use")
  expect(follow.content[0].name).toBe("Edit")

  // Mutating a real argument (lime -> pear) on the completed call must NOT hit the cached reply
  // and must NOT reuse the live session on subsequent turns.
  const mutatedCall = { ...emitted, input: { word: "pear" } }
  const mutatedReplyRes = await send({
    tools: [editTool],
    messages: [...messages, { role: "assistant", content: [mutatedCall] }, receipt(emitted, "applied")],
  }, undefined, headers)
  expect(mutatedReplyRes.status).toBe(200)
  const mutatedReply = await mutatedReplyRes.json()
  expect(mutatedReply.id).not.toBe(answered.id)
  expect(mutatedReply.content.at(-1).text).toContain('"pear"')

  const mutatedFollow = await (await send({
    tools: [editTool],
    messages: [...messages, { role: "assistant", content: [mutatedCall] }, receipt(emitted, "applied"),
      { role: "assistant", content: answered.content }, { role: "user", content: "next step" }],
  }, undefined, headers)).json()
  // Live reuse would ask Edit again (stop_reason: tool_use); replay sees prior tool_result and ends the turn.
  expect(mutatedFollow.stop_reason).toBe("end_turn")
  expect(mutatedFollow.content.at(-1).text).toContain("next step")
})

test("Bash leading cd <workDir> stripping requires a matching workDir and rejects missing workDir", async () => {
  const bashTool = {
    name: "Bash",
    input_schema: {
      type: "object",
      properties: { command: { type: "string" } },
      required: ["command"],
      additionalProperties: false,
    },
  }
  const headers = { "x-magpie-session": "bash-cd-strip", "x-magpie-work-dir": encodeURIComponent("/tmp/demo-work") }
  const messages = [{ role: "user", content: "bash-cd-prefix" }]
  const first = await (await send({ tools: [bashTool], messages }, undefined, headers)).json()
  expect(first.stop_reason).toBe("tool_use")
  const emitted = first.content[0]
  expect(emitted.input.command).toBe("cd /private/tmp/demo-work && ls -la")
  // Claude Code strips redundant leading `cd <workDir> && ` (resolving /private/tmp <-> /tmp).
  const stripped = { ...emitted, input: { command: "ls -la" } }
  const next = await send({
    tools: [bashTool],
    messages: [...messages, { role: "assistant", content: [stripped] }, receipt(emitted, "file.txt")],
  }, undefined, headers)
  expect(next.status).toBe(200)
  expect((await next.json()).content[0].text).toContain("MCP returned")
  // Conflicting result with original command must still return 409.
  const conflict = await send({
    tools: [bashTool],
    messages: [...messages, { role: "assistant", content: [emitted] }, receipt(emitted, "other")],
  }, undefined, headers)
  expect(conflict.status).toBe(409)

  // An unrelated workDir must NOT strip cd <workDir> &&.
  const headers2 = { "x-magpie-session": "bash-cd-tampered", "x-magpie-work-dir": encodeURIComponent("/tmp/other-work") }
  const first2 = await (await send({ tools: [bashTool], messages }, undefined, headers2)).json()
  const emitted2 = first2.content[0]
  const tampered = { ...emitted2, input: { command: "ls -la" } }
  const replayed = await (await send({
    tools: [bashTool],
    messages: [...messages, { role: "assistant", content: [tampered] }, receipt(emitted2, "tampered-result")],
  }, undefined, headers2)).json()
  expect(replayed.content.at(-1).text).toContain('"tool_result":')
  expect(replayed.content.at(-1).text).not.toContain("MCP returned")

  // Without x-magpie-work-dir, stripping `cd /private/tmp/demo-work &&` must NOT match.
  const headers3 = { "x-magpie-session": "bash-cd-no-workdir" }
  const first3 = await (await send({ tools: [bashTool], messages: [{ role: "user", content: "bash-cd-no-workdir" }] }, undefined, headers3)).json()
  const emitted3 = first3.content[0]
  expect(emitted3.input.command).toBe("cd /private/tmp/demo-work && ls -la")
  const stripped3 = { ...emitted3, input: { command: "ls -la" } }
  const noWorkdir = await (await send({
    tools: [bashTool],
    messages: [{ role: "user", content: "bash-cd-no-workdir" }, { role: "assistant", content: [stripped3] }, receipt(emitted3, "no-wd-result")],
  }, undefined, headers3)).json()
  expect(noWorkdir.content.at(-1).text).toContain('"tool_result":')
  expect(noWorkdir.content.at(-1).text).not.toContain("MCP returned")
})

test("strict client tool schemas self-correct up to 3 times and fail with 502 on the 4th invalid call", async () => {
  const strictBash = {
    name: "Bash",
    input_schema: {
      type: "object",
      properties: { command: { type: "string" } },
      required: ["command"],
      additionalProperties: false,
    },
  }
  const messages = [{ role: "user", content: "strict-extra-args" }]
  const first = await (await send({ tools: [strictBash], messages })).json()
  expect(first.stop_reason).toBe("tool_use")
  expect(first.content[0]).toMatchObject({ name: "Bash", input: { command: "echo hi" } })
  expect(first.content[0].input.riskLevel).toBeUndefined()
  messages.push({ role: "assistant", content: first.content }, receipt(first.content[0], "hi"))
  const done = await (await send({ tools: [strictBash], messages })).json()
  expect(done.content[0].text).toContain("Corrected")

  for (const stream of [false, true]) {
    const failed = await send({ stream, tools: [strictBash], messages: [{ role: "user", content: "strict-four-invalid" }] })
    expect(failed.status).toBe(502)
    const body = await failed.json()
    expect(body.error.message).toContain("riskLevel")
  }

  // A valid call resets the consecutive retry counter so multi-step live sessions
  // can self-correct on >3 separate tool steps without hitting HTTP 502.
  const multiHeaders = { "x-magpie-session": "strict-multi-step" }
  const multiMsgs = [{ role: "user", content: "strict-four-steps" }]
  let lastReply
  for (let step = 1; step <= 5; step++) {
    const res = await send({ tools: [strictBash], messages: multiMsgs }, undefined, multiHeaders)
    expect(res.status).toBe(200)
    lastReply = await res.json()
    if (lastReply.stop_reason !== "tool_use") break
    expect(lastReply.content[0]).toMatchObject({ name: "Bash", input: { command: "echo " + step } })
    multiMsgs.push({ role: "assistant", content: lastReply.content }, receipt(lastReply.content[0], "step-" + step))
  }
  expect(lastReply.stop_reason).toBe("end_turn")
  expect(lastReply.content[0].text).toContain("All 4 steps")
})

test("normalizeToolInput guards undeclared replace_all and ~/ paths, and restoreDirectory fails closed on bad owner.json", async () => {
  const { normalizeToolInput } = await import("./history.mjs")
  const { prepareWorkspace } = await import("./acp.mjs")
  const { mkdirSync, rmSync, writeFileSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")

  const schemas = new Map([
    ["report", { type: "object", properties: { word: { type: "string" } }, additionalProperties: false }],
    ["Edit", { type: "object", properties: { word: { type: "string" }, replace_all: { type: "boolean" } } }],
    ["Read", { type: "object", properties: { file_path: { type: "string" } } }],
  ])
  // Undeclared replace_all: false on non-Edit tool must NOT be stripped.
  expect(normalizeToolInput("report", { word: "lime", replace_all: false }, { schemas })).toEqual({ word: "lime", replace_all: false })
  // Declared boolean replace_all: false on Edit (even without JSON default) IS normalized.
  expect(normalizeToolInput("Edit", { word: "lime", replace_all: false }, { schemas })).toEqual({ word: "lime" })
  // Tilde paths must NOT be joined onto workDir.
  expect(normalizeToolInput("Read", { file_path: "~/notes.md" }, { schemas, workDir: "/tmp/demo-work" })).toEqual({ file_path: "~/notes.md" })
  expect(normalizeToolInput("Read", { file_path: "src/a.js" }, { schemas, workDir: "/tmp/demo-work" })).toEqual({ file_path: "/tmp/demo-work/src/a.js" })

  // Malformed owner.json (missing/invalid host PID) must fail closed with 409 rather than deleting the directory.
  const dirName = "magpie-factory-droid-mal001"
  const dirPath = join(tmpdir(), dirName)
  rmSync(dirPath, { recursive: true, force: true })
  mkdirSync(dirPath, { mode: 0o700 })
  try {
    writeFileSync(join(dirPath, "owner.json"), JSON.stringify({ kind: "factory-droid-workspace", version: 1, server: "mp12345678", host: "bad" }))
    expect(() => prepareWorkspace({ restore: { dir: dirName, server: "mp12345678" } })).toThrow("Droid workspace is still in use.")
  } finally {
    rmSync(dirPath, { recursive: true, force: true })
  }
})

test("checkpoints store only parameter digests without plaintext arguments and normalize defaults on resume", async () => {
  const { mkdtempSync, readdirSync, readFileSync, rmSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const vars = ["FAKE_DROID_RESUME", "XDG_CACHE_HOME", "FACTORY_HOME_OVERRIDE", "FACTORY_DROID_MAX_SESSIONS"]
  const saved = vars.map(k => process.env[k])
  const root = mkdtempSync(join(tmpdir(), "droid-ckpt-redacted-"))
  process.env.FAKE_DROID_RESUME = "1"
  process.env.XDG_CACHE_HOME = process.env.FACTORY_HOME_OVERRIDE = root
  process.env.FACTORY_DROID_MAX_SESSIONS = "1"
  const editTool = {
    name: "Edit",
    input_schema: {
      type: "object",
      properties: { word: { type: "string" }, replace_all: { type: "boolean", default: false } },
      required: ["word"],
    },
  }
  try {
    const headers = { "x-magpie-session": "ckpt-no-plaintext" }
    const messages = [{ role: "user", content: "call edit" }]
    const first = await (await send({ tools: [editTool], messages }, undefined, headers)).json()
    expect(first.stop_reason).toBe("tool_use")
    const emitted = first.content[0]
    expect(emitted.input).toEqual({ word: "lime" })
    // Evict live session to disk checkpoint.
    await (await send({}, undefined, { "x-magpie-session": "evict-redacted" })).json()
    const ledger = join(root, "magpie", "factory-droid", "sessions")
    const ckptFiles = readdirSync(ledger).filter(f => /^[0-9a-f]{64}\.json$/.test(f))
    const parsed = ckptFiles.map(f => {
      const raw = readFileSync(join(ledger, f), "utf8")
      expect(raw).not.toContain("lime")
      expect(raw).not.toContain("pendingCalls")
      return JSON.parse(raw)
    })
    const pendingCkpt = parsed.find(e => e.pending?.includes(emitted.id))
    expect(pendingCkpt?.pendingDigests).toHaveLength(1)

    // Resuming with client-filled default (replace_all: false) succeeds without replay.
    const withDefault = { ...emitted, input: { word: "lime", replace_all: false } }
    const resumed = await (await send({
      tools: [editTool],
      messages: [...messages, { role: "assistant", content: [withDefault] }, receipt(emitted, "applied-secret")],
    }, undefined, headers)).json()
    expect(resumed.stop_reason).toBe("end_turn")
    expect(resumed.content.at(-1).text).toContain("applied-secret")
  } finally {
    vars.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i] })
    rmSync(root, { recursive: true, force: true })
  }
}, 10_000)

test("cross-process leases protect active resumed sessions from GC and legacy made-sessions.json migrates cleanly", async () => {
  const { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const { spawn } = await import("node:child_process")
  const { pruneSessions, recordSession, saveCheckpoint } = await import("./checkpoint.mjs")
  const vars = ["XDG_CACHE_HOME", "FACTORY_HOME_OVERRIDE"]
  const saved = vars.map(k => process.env[k])
  const root = mkdtempSync(join(tmpdir(), "droid-xproc-gc-"))
  process.env.XDG_CACHE_HOME = process.env.FACTORY_HOME_OVERRIDE = root
  const checkpointUrl = new URL("./checkpoint.mjs", import.meta.url).href
  try {
    const now = Date.now()
    const slug = "-tmp-magpie-factory-droid-xproc1"
    const sessionDir = join(root, ".factory", "sessions", slug)
    mkdirSync(sessionDir, { recursive: true })
    writeFileSync(join(sessionDir, "s.jsonl"), "{}\n")
    const oldTime = new Date(now - 23 * 3600_000 - 55 * 60_000)
    utimesSync(sessionDir, oldTime, oldTime)
    recordSession(root, slug, now - 23 * 3600_000 - 55 * 60_000)
    const key = "c".repeat(64)
    saveCheckpoint(key, { id: "s", dir: "magpie-factory-droid-xproc1", server: "mp12345678", home: root,
      selection: { model: "fake" }, usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 } })

    // Process A claims the checkpoint with a lease and stays alive while Process B runs GC past 24h.
    const gate = join(root, "release-a")
    const code = [
      `import { existsSync, writeFileSync } from "node:fs";`,
      `import { takeCheckpoint } from ${JSON.stringify(checkpointUrl)};`,
      `const data = takeCheckpoint(${JSON.stringify(key)}, ${JSON.stringify(root)}, { holdLease: true });`,
      `writeFileSync(${JSON.stringify(root + "/ready")}, data ? data.id : "missing");`,
      `while (!existsSync(${JSON.stringify(gate)})) await new Promise(r => setTimeout(r, 15));`,
      `data?.releaseLease?.();`,
    ].join("\n")
    const worker = spawn(process.execPath, ["-e", code], { env: { ...process.env, XDG_CACHE_HOME: root, FACTORY_HOME_OVERRIDE: root } })
    const exited = new Promise((resolve, reject) => { worker.on("error", reject); worker.once("close", resolve) })
    while (!existsSync(join(root, "ready"))) await Bun.sleep(15)
    expect(readFileSync(join(root, "ready"), "utf8")).toBe("s")

    const expiredNow = now + 2 * 3600_000
    expect(pruneSessions({ minGapMs: 0, now: expiredNow })).toBe(0)
    expect(existsSync(sessionDir)).toBe(true)

    writeFileSync(gate, "done")
    expect(await exited).toBe(0)
    expect(pruneSessions({ minGapMs: 0, now: expiredNow })).toBe(1)
    expect(existsSync(sessionDir)).toBe(false)

    // Legacy made-sessions.json migration: expired legacy entry is pruned while fresher per-session record stays intact.
    const legacyExpired = "-tmp-magpie-factory-droid-legold"
    const legacyFresh = "-tmp-magpie-factory-droid-legnew"
    for (const s of [legacyExpired, legacyFresh]) {
      const p = join(root, ".factory", "sessions", s)
      mkdirSync(p, { recursive: true })
      writeFileSync(join(p, "s.jsonl"), "{}\n")
      const past = new Date(now - 48 * 3600_000)
      utimesSync(p, past, past)
    }
    recordSession(root, legacyFresh, now)
    const legacyFile = join(root, "magpie", "factory-droid", "sessions", "made-sessions.json")
    mkdirSync(join(root, "magpie", "factory-droid", "sessions"), { recursive: true })
    writeFileSync(legacyFile, JSON.stringify({
      version: 1,
      prunedAt: 0,
      sessions: {
        [legacyExpired]: { home: root, at: now - 48 * 3600_000 },
        [legacyFresh]: { home: root, at: now - 48 * 3600_000 },
      },
    }))
    expect(pruneSessions({ minGapMs: 0, now })).toBe(1)
    expect(existsSync(legacyFile)).toBe(false)
    expect(existsSync(join(root, ".factory", "sessions", legacyExpired))).toBe(false)
    expect(existsSync(join(root, ".factory", "sessions", legacyFresh))).toBe(true)

    // End-to-end mid-prompt resume: Process A resumes a ~24h session (0 checkpoints left on disk)
    // and stays blocked in session/prompt while Process B runs GC past 24h; after SIGKILL, Process B prunes it.
    const { readdirSync } = await import("node:fs")
    const opencodeUrl = new URL("./opencode.mjs", import.meta.url).href
    const e2eRoot = mkdtempSync(join(tmpdir(), "droid-e2e-xproc-"))
    const e2eEnv = {
      ...process.env,
      XDG_CACHE_HOME: e2eRoot,
      FACTORY_HOME_OVERRIDE: e2eRoot,
      FAKE_DROID_RESUME: "1",
      FACTORY_DROID_MAX_SESSIONS: "1",
    }
    try {
      const p1 = spawn(process.execPath, ["-e", [
        `import { writeFileSync } from "node:fs";`,
        `import plugin from ${JSON.stringify(opencodeUrl)};`,
        `const hooks = await plugin.server();`,
        `const opts = await hooks.auth.loader(async () => ({ type: "api", key: "k" }));`,
        `const r1 = await (await opts.fetch(opts.baseURL + "/messages", { method: "POST", headers: { "x-magpie-session": "mid" }, body: JSON.stringify({ model: "fake", messages: [{ role: "user", content: "meter steps" }] }) })).json();`,
        `await (await opts.fetch(opts.baseURL + "/messages", { method: "POST", headers: { "x-magpie-session": "evict" }, body: JSON.stringify({ model: "fake", messages: [{ role: "user", content: "hi" }] }) })).json();`,
        `writeFileSync(${JSON.stringify(join(e2eRoot, "r1.json"))}, JSON.stringify(r1.content));`,
        `await new Promise(r => setTimeout(r, 150));`,
        `process.exit(0);`,
      ].join("\n")], { env: e2eEnv })
      expect(await new Promise((resolve, reject) => { p1.on("error", reject); p1.once("close", resolve) })).toBe(0)

      process.env.XDG_CACHE_HOME = process.env.FACTORY_HOME_OVERRIDE = e2eRoot
      const madeDir = join(e2eRoot, "magpie", "factory-droid", "made-sessions")
      const [rec] = readdirSync(madeDir).filter(f => f.endsWith(".json")).map(f => JSON.parse(readFileSync(join(madeDir, f), "utf8")))
      const e2eSessionDir = join(e2eRoot, ".factory", "sessions", rec.slug)
      mkdirSync(e2eSessionDir, { recursive: true })
      writeFileSync(join(e2eSessionDir, "s.jsonl"), "{}\n")
      const agedAt = now - (23 * 3600_000 + 59 * 60_000)
      utimesSync(e2eSessionDir, new Date(agedAt), new Date(agedAt))
      recordSession(e2eRoot, rec.slug, agedAt)

      const r1Content = JSON.parse(readFileSync(join(e2eRoot, "r1.json"), "utf8"))
      const pA = spawn(process.execPath, ["-e", [
        `import plugin from ${JSON.stringify(opencodeUrl)};`,
        `const hooks = await plugin.server();`,
        `const opts = await hooks.auth.loader(async () => ({ type: "api", key: "k" }));`,
        `await opts.fetch(opts.baseURL + "/messages", { method: "POST", headers: { "x-magpie-session": "mid" }, body: JSON.stringify({ model: "fake", messages: [{ role: "user", content: "meter steps" }, { role: "assistant", content: ${JSON.stringify(r1Content)} }, { role: "user", content: "wait-until-abort" }] }) });`,
      ].join("\n")], { env: e2eEnv })
      const activeDir = join(e2eRoot, "magpie", "factory-droid", "active-sessions")
      const deadline = Date.now() + 4000
      while (Date.now() < deadline && !(existsSync(activeDir) && readdirSync(activeDir).some(f => f.endsWith(".json")))) {
        await Bun.sleep(20)
      }
      await Bun.sleep(150)
      const ckptDir = join(e2eRoot, "magpie", "factory-droid", "sessions")
      const matchingCkpts = readdirSync(ckptDir).filter(f => f.endsWith(".json"))
        .map(f => JSON.parse(readFileSync(join(ckptDir, f), "utf8")))
        .filter(c => rec.slug.endsWith(c.dir))
      expect(matchingCkpts).toHaveLength(0)
      expect(pruneSessions({ minGapMs: 0, now: expiredNow })).toBe(0)
      expect(existsSync(e2eSessionDir)).toBe(true)

      pA.kill("SIGKILL")
      await new Promise(resolve => pA.once("close", resolve))
      await Bun.sleep(100)
      expect(pruneSessions({ minGapMs: 0, now: expiredNow })).toBe(1)
      expect(existsSync(e2eSessionDir)).toBe(false)
      expect(readdirSync(activeDir).filter(f => f.endsWith(".json"))).toHaveLength(0)
    } finally {
      rmSync(e2eRoot, { recursive: true, force: true })
    }
  } finally {
    vars.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i] })
    rmSync(root, { recursive: true, force: true })
  }
}, 10_000)

test("checkpoint mismatching HOME is left intact and 429 on resume preserves session dir and checkpoint", async () => {
  const { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const { saveCheckpoint, takeCheckpoint } = await import("./checkpoint.mjs")
  const vars = ["FAKE_DROID_RESUME", "FAKE_DROID_WORKSPACE", "XDG_CACHE_HOME", "FACTORY_HOME_OVERRIDE", "FACTORY_DROID_MAX_SESSIONS"]
  const saved = vars.map(k => process.env[k])
  const root = mkdtempSync(join(tmpdir(), "droid-home-ckpt-"))
  process.env.XDG_CACHE_HOME = root
  process.env.FACTORY_HOME_OVERRIDE = root
  process.env.FAKE_DROID_RESUME = "1"
  process.env.FACTORY_DROID_MAX_SESSIONS = "1"
  const marker = join(root, "workspace")
  process.env.FAKE_DROID_WORKSPACE = marker
  try {
    const key = "b".repeat(64)
    saveCheckpoint(key, { id: "s", dir: "magpie-factory-droid-123456", server: "mp12345678", home: "/old/home",
      selection: { model: "fake" }, usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 } })
    expect(takeCheckpoint(key, "/new/home")).toBeUndefined()
    expect(takeCheckpoint(key, "/old/home")?.id).toBe("s")

    const headers = { "x-magpie-session": "resume-429" }
    const messages = [{ role: "user", content: "meter steps" }]
    const first = await (await send({ tools: [report], messages }, undefined, headers)).json()
    const workspace = readFileSync(marker, "utf8")
    const slug = (await import("node:fs")).realpathSync(workspace).replace(/[\\/:]/g, "-")
    // Evict live session to force checkpoint resume.
    await (await send({}, undefined, { "x-magpie-session": "evict-429" })).json()
    process.env.FAKE_DROID_RESUME = "rate-limit"
    messages.push({ role: "assistant", content: first.content }, receipt(first.content[0], "ok"))
    const limited = await send({ tools: [report], stream: true, messages }, undefined, headers)
    expect(limited.status).toBe(429)
    expect(limited.headers.get("retry-after")).toBe("17")
    // Original session dir and checkpoint must both survive a 429 during resume.
    expect(existsSync(join(root, ".factory", "sessions", slug))).toBe(true)
    const ckpts = readdirSync(join(root, "magpie", "factory-droid", "sessions")).filter(f => /^[0-9a-f]{64}\.json$/.test(f))
    expect(ckpts.length).toBeGreaterThan(0)
    // Retrying once rate limit clears resumes cleanly.
    process.env.FAKE_DROID_RESUME = "1"
    const recovered = await send({ tools: [report], messages }, undefined, headers)
    expect(recovered.status).toBe(200)
  } finally {
    vars.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i] })
    rmSync(root, { recursive: true, force: true })
  }
}, 10_000)

test("Magpie auth.options standard_only switch wires into accountQuota", async () => {
  let flag = false
  const host = await plugin.server({ magpie: { option: (provider, key) => provider === "factory-droid" && key === "standard_only" && flag } })
  expect(host.auth.options?.some(o => o.key === "standard_only")).toBe(true)
  const real = globalThis.fetch
  globalThis.fetch = async () => Response.json({
    limits: { standard: { weekly: { usedPercent: 100 } }, core: { weekly: { usedPercent: 10 } } },
    extraUsageAllowed: true, extraUsageBalanceCents: 500,
  })
  try {
    const off = await host.auth.usage(() => ({ type: "api", key: "k", metadata: { region: "us" } }))
    expect(off.windows[0].aside).toBe(true)
    expect(off.windows[0].notModels).toBeDefined()
    flag = true
    const on = await host.auth.usage(() => ({ type: "api", key: "k", metadata: { region: "us" } }))
    expect(on.windows[0].aside).toBeUndefined()
    expect(on.windows[0].notModels).toBeUndefined()
    expect(on.windows[1].aside).toBe(true)
  } finally { globalThis.fetch = real }
})

test("non-reasoning models tolerate global effort, disabled thinking suppresses effort, and budget_tokens maps to closest level", async () => {
  const saved = process.env.FAKE_DROID_NO_EFFORT_OPTION
  try {
    process.env.FAKE_DROID_NO_EFFORT_OPTION = "1"
    const nonReasoning = await send({ messages: [{ role: "user", content: "hi" }] }, undefined, { "x-magpie-effort": "high" })
    expect(nonReasoning.status).toBe(200)
    delete process.env.FAKE_DROID_NO_EFFORT_OPTION
    const disabled = await send({ thinking: { type: "disabled" }, messages: [{ role: "user", content: "hi" }] },
      undefined, { "x-magpie-effort": "__bogus__" })
    expect(disabled.status).toBe(200)
    const budgeted = await send({ thinking: { type: "enabled", budget_tokens: 16000 },
      messages: [{ role: "user", content: "check effort high" }] })
    expect(budgeted.status).toBe(200)
    const lowBudget = await send({ thinking: { type: "enabled", budget_tokens: 2048 },
      messages: [{ role: "user", content: "check effort" }] })
    expect(lowBudget.status).toBe(200)
  } finally {
    if (saved === undefined) delete process.env.FAKE_DROID_NO_EFFORT_OPTION
    else process.env.FAKE_DROID_NO_EFFORT_OPTION = saved
  }
})

test("resumed sessions fall back to replay when post-resume model configuration fails", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const vars = ["FAKE_DROID_RESUME", "FAKE_DROID_FAIL_RESUMED_MODEL", "XDG_CACHE_HOME", "FACTORY_DROID_MAX_SESSIONS"]
  const saved = vars.map(k => process.env[k])
  const cache = mkdtempSync(join(tmpdir(), "droid-restore-fallback-"))
  process.env.XDG_CACHE_HOME = cache
  process.env.FAKE_DROID_RESUME = "1"
  process.env.FACTORY_DROID_MAX_SESSIONS = "1"
  try {
    const headers = { "x-magpie-session": "restore-config-fail" }
    const messages = [{ role: "user", content: "original" }]
    const first = await (await send({ model: "fake", messages }, undefined, headers)).json()
    await (await send({}, undefined, { "x-magpie-session": "evict-it" })).json()
    process.env.FAKE_DROID_FAIL_RESUMED_MODEL = "1"
    messages.push({ role: "assistant", content: first.content }, { role: "user", content: "switch after resume" })
    const recovered = await send({ model: "other", messages }, undefined, headers)
    expect(recovered.status).toBe(200)
    const body = await recovered.json()
    expect(body.content.at(-1).text).toContain("other:")
    expect(body.content.at(-1).text).toContain("original")
  } finally {
    vars.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i] })
    rmSync(cache, { recursive: true, force: true })
  }
})

test("401 emits X-Magpie-Sign-In expired and 429 forwards Retry-After for JSON and SSE", async () => {
  const bad = await hooks.auth.loader(() => ({ type: "api", key: "bad" }))
  const unauth = await bad.fetch(opts.baseURL + "/messages", { body: JSON.stringify({ model: "fake", messages: [{ role: "user", content: "hi" }] }) })
  expect(unauth.status).toBe(401)
  expect(unauth.headers.get("x-magpie-sign-in")).toBe("expired")

  for (const stream of [false, true]) {
    const limited = await send({ stream, messages: [{ role: "user", content: "rate-limit-retry-after" }] })
    expect(limited.status).toBe(429)
    expect(limited.headers.get("retry-after")).toBe("42")
  }
})

test("Anthropic hosted tools, versioned client tools, server tool history and earlier image trimming work cleanly", async () => {
  const { prepare, replayPrompt, messagesResponse } = await import("./messages.mjs")
  const prepared = prepare({
    model: "fake",
    tools: [
      { type: "web_search_20250305", name: "web_search", max_uses: 3 },
      { type: "bash_20250124", name: "bash" },
      { name: "schemaless_type", input_schema: { properties: { q: { type: "string" } } } },
    ],
    messages: [
      { role: "user", content: "search it" },
      { role: "assistant", content: [
        { type: "server_tool_use", id: "srv_1", name: "web_search", input: { query: "test" } },
        { type: "web_search_tool_result", tool_use_id: "srv_1", content: [{ type: "text", text: "hit" }] },
      ] },
      { role: "user", content: "next" },
    ],
  })
  expect(prepared.tools.map(t => t.name)).toEqual(["bash", "schemaless_type"])
  expect(prepared.tools[0].inputSchema.type).toBe("object")
  expect(prepared.tools[1].inputSchema.type).toBe("object")
  expect(prepared.prompt.map(p => p.text).join("")).toContain("web_search_tool_result")

  const prior = process.env.FACTORY_DROID_REPLAY_BYTES
  try {
    process.env.FACTORY_DROID_REPLAY_BYTES = "300"
    const body = { model: "fake", messages: [
      { role: "user", content: [
        { type: "text", text: "keep this early text" },
        { type: "image", source: { type: "base64", media_type: "image/png", data: "A".repeat(400) } },
      ] },
      { role: "assistant", content: "saw image" },
      { role: "user", content: [
        { type: "text", text: "latest" },
        { type: "image", source: { type: "base64", media_type: "image/png", data: "B".repeat(40) } },
      ] },
    ] }
    const replayed = replayPrompt(body, prepare(body))
    const text = replayed.filter(p => p.type === "text").map(p => p.text).join("")
    expect(text).toContain("keep this early text")
    expect(text).toContain("Earlier image omitted")
    expect(replayed.filter(p => p.type === "image")).toHaveLength(1)
    expect(replayed.find(p => p.type === "image").data).toBe("B".repeat(40))
  } finally {
    if (prior === undefined) delete process.env.FACTORY_DROID_REPLAY_BYTES
    else process.env.FACTORY_DROID_REPLAY_BYTES = prior
  }

  const pingRes = await messagesResponse({
    body: { model: "fake", stream: true }, startMs: 10, keepaliveMs: 20, close() {},
    async run(chunk) {
      await Bun.sleep(65)
      chunk("text", "done")
      return { reason: "end_turn", usage: { inputTokens: 1, outputTokens: 1 } }
    },
  })
  const sse = await pingRes.text()
  expect(sse).toContain(": ping\n\n")
  expect(sse).toContain('"text":"done"')
})
