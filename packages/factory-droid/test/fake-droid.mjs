#!/usr/bin/env node
import assert from "node:assert/strict"
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { createInterface } from "node:readline"
import { spawn, spawnSync } from "node:child_process"
import { join } from "node:path"

function writeUsage(inputTokens, outputTokens, cacheReadTokens) {
  const dir = join(process.env.FACTORY_HOME_OVERRIDE, ".factory", "sessions", realpathSync(process.cwd()).replace(/[\\/:]/g, "-"))
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "s.settings.json"), JSON.stringify({ tokenUsage: { inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens: 9 } }))
}


const probeGate = process.env.FAKE_DROID_PROBE_GATE
async function waitForFile(file) {
  while (!existsSync(file)) await new Promise(resolve => setTimeout(resolve, 10))
}
if (process.argv.includes("--list-tools")) {
  assert.ok(!existsSync("package.json"), "probe inherited the caller's project")
  if (probeGate) {
    const tmp = probeGate + ".pid." + process.pid + ".tmp"
    writeFileSync(tmp, String(process.pid))
    renameSync(tmp, probeGate + ".pid")
    await waitForFile(probeGate)
  }
  // The real CLI needs about 3 seconds to start.
  const delay = Number(process.env.FAKE_DROID_LIST_TOOLS_DELAY)
  if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay))
  if (process.env.FAKE_DROID_LIST_TOOLS_FAIL) process.exit(1)
  if (process.env.FAKE_DROID_IMAGE) console.log("  • GenerateImage (Generate Image) - status: blocked")
  process.exit(0)
}
assert.deepEqual(process.argv.slice(2, 6), ["exec", "--output-format", "acp", "--settings"])
const settings = JSON.parse(readFileSync(process.argv[6]))
assert.equal(settings.sessionDefaultSettings.autonomyLevel, "off")
assert.equal(settings.hooks.PreToolUse[0].hooks[0].onFailure, "block")
const reply = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n")
const update = (value, sessionId = "s") => reply({ method: "session/update", params: { sessionId, update: value } })
let mcp, serverName, seq = 0
const awaiting = new Map()
function ask(method, params) {
  const id = ++seq
  return new Promise((resolve, reject) => {
    awaiting.set(id, { resolve, reject })
    mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n")
  })
}
assert.equal(process.argv.at(-2), "--only-tools")
const allowed = process.argv.at(-1)
const builtin = ["WebSearch", "GenerateImage"].includes(allowed) ? allowed : undefined
const catalogFixture = process.env.FAKE_DROID_CATALOG
const fixture = catalogFixture && JSON.parse(readFileSync(catalogFixture, "utf8"))
const listing = fixture?.[process.env.FACTORY_API_KEY || "local"] ?? {}
if (catalogFixture) appendFileSync(catalogFixture + ".calls", "spawn\n")
// Droid 1.21.1 answers a level the model lacks by keeping its current one, and
// refuses only a name it does not know. These are the levels of deepseek-v4.1-flash-1017.
const levels = listing.picker ? ["low"] : ["off", "low", "high", "max"]
const knownLevels = ["none", "off", "minimal", "low", "medium", "high", "xhigh", "max"]
const defaultEffort = listing.picker && listing.picker !== "notification" ? "low" : "high"
function optionsFor(model) {
  if (process.env.FAKE_DROID_NO_EFFORT_OPTION) return []
  const effortOption = { id: listing.picker ? "effort-" + model : "effort", category: "thought_level", type: "select",
    currentValue: effort ?? defaultEffort, options: levels.map(value => ({ value, name: value })) }
  if (!listing.picker) return [effortOption]
  return [
    { id: "pick-model", category: "model", type: "select", currentValue: model,
      options: [{ group: "Offered", options: listing.nativeModels ?? [{ value: "fake", name: "Picker model" }, { value: "denied", disabled: true }] }] },
    effortOption,
  ]
}
let model = "start", mode = listing.mode, effort, tools = [], promptId, waitingForTool = false, steer, approved
// A line on stdout that is not part of ACP, like an update notice.
if (process.env.FAKE_DROID_NOTICE) console.log(process.env.FAKE_DROID_NOTICE)
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line)
  switch (method) {
    case "initialize":
      assert.equal(params.clientInfo.name, "@magpie-community/opencode-factory-droid-auth")
      if (process.env.FAKE_DROID_UNLINK_BIN) try { unlinkSync(process.env.FAKE_DROID_UNLINK_BIN) } catch {}
      reply({ id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: process.env.FAKE_DROID_RESUME ? { resume: {} } : {}, _meta: { factory: { modelsList: !listing.legacy, promptWhileRunning: !process.env.FAKE_DROID_NO_STEER } }, promptCapabilities: { image: true } } } })
      break
    case "_factory/models/list":
      if (probeGate) {
        await waitForFile(probeGate + ".pid")
        if (listing.observeClose) process.once("exit", () => writeFileSync(probeGate + ".catalog-closed", ""))
      }
      if (listing.delay) await new Promise(resolve => setTimeout(resolve, listing.delay))
      if (listing.error) { reply({ id, error: listing.error }); break }
      if ("models" in listing) { reply({ id, result: { models: listing.models } }); break }
      reply({ id, result: { models: [{ id: "fake", displayName: "Fake model", supportedReasoningEfforts: ["low", "high"], disabledReasoningEfforts: ["high"] }, { id: "locked", disabled: true }] } })
      break
    case "session/resume":
      assert.equal(params.sessionId, "s")
      assert.equal(realpathSync(params.cwd), realpathSync(process.cwd()))
      if (process.env.FAKE_DROID_RESUME === "rate-limit") {
        reply({ id, error: { code: -32603, message: "Rate limited on resume", data: { status: 429, retryAfter: 17 } } })
        break
      }
      if (process.env.FAKE_DROID_RESUME === "decline") {
        reply({ id, error: { code: -32602, message: "Session unavailable" } })
        break
      }
      model = "fake"
      reply({ id, result: { models: { currentModelId: model }, configOptions: optionsFor(model) } })
      break
    case "session/new": {
      assert.equal(realpathSync(params.cwd), realpathSync(process.cwd()))
      if (process.env.FAKE_DROID_WORKSPACE) writeFileSync(process.env.FAKE_DROID_WORKSPACE, params.cwd)
      if (process.env.FACTORY_API_KEY === "bad") {
        reply({ id, error: { code: -32000, message: "Authentication required" } })
        break
      }
      const [server] = params.mcpServers
      if (server) {
        serverName = server.name
        assert.equal(allowed, "ToolSearch,MCP:" + serverName)
        const project = JSON.parse(readFileSync(".factory/mcp.json")).mcpServers[serverName]
        assert.deepEqual(project.args, server.args)
        assert.deepEqual(project.env, Object.fromEntries(server.env.map(v => [v.name, v.value])))
        mcp = spawn(server.command, server.args, { env: { ...process.env, ...project.env }, stdio: ["pipe", "pipe", "inherit"] })
        createInterface({ input: mcp.stdout }).on("line", line => {
          const { id, result, error } = JSON.parse(line)
          const pending = awaiting.get(id)
          awaiting.delete(id)
          if (error) pending.reject(new Error(error.message))
          else pending.resolve(result)
        })
        tools = (await ask("tools/list")).tools
      } else assert.equal(allowed, builtin ?? "ToolSearch")
      reply({ id, result: { sessionId: "s", modes: { currentModeId: mode }, models: { currentModelId: model, availableModels: listing.availableModels }, configOptions: optionsFor(model) } })
      break
    }
    case "session/set_mode":
      mode = params.modeId
      reply({ id, result: {} })
      break
    case "session/set_model":
      if (process.env.FAKE_DROID_FAIL_RESUMED_MODEL && model === "fake") {
        reply({ id, error: { code: -32603, message: "Cannot switch model on resumed session" } })
        break
      }
      if (listing.picker) assert.ok(["legacy-set", "legacy-notify"].includes(listing.picker))
      model = params.modelId
      reply({ id, result: listing.picker === "legacy-notify" ? {} : { configOptions: optionsFor(model) } })
      break
    case "session/set_config_option":
      if (params.configId === "pick-model") {
        if (listing.modelError) { reply({ id, error: listing.modelError }); break }
        if (listing.picker === "legacy-set" || listing.picker === "legacy-notify") {
          if (listing.picker === "legacy-notify") update({ sessionUpdate: "config_option_update", configOptions: optionsFor(model) })
          reply({ id, error: { code: -32601, message: "Use legacy model selection" } })
        } else {
          if (listing.picker !== "ignored") model = params.value
          if (listing.picker === "notification") {
            update(undefined)
            update({ sessionUpdate: "config_option_update", configOptions: optionsFor(model) })
            reply({ id, result: {} })
          } else reply({ id, result: { configOptions: optionsFor(model) } })
        }
        break
      }
      assert.equal(model, "fake")
      if (catalogFixture) appendFileSync(catalogFixture + ".effort", params.value + "\n")
      assert.equal(params.configId, listing.picker ? "effort-" + model : "effort")
      if (!knownLevels.includes(params.value)) {
        reply({ id, error: { code: -32602, message: "Invalid params: Invalid reasoning effort value: " + params.value, data: { configId: params.configId, value: params.value } } })
        break
      }
      if (levels.includes(params.value) && !process.env.FAKE_DROID_IGNORE_EFFORT) effort = params.value
      reply({ id, result: { configOptions: optionsFor(model) } })
      break
    case "session/prompt": {
      assert.equal(params.sessionId, "s")
      const content = params.prompt.map((p) => p.text ?? p.mimeType).join("")
      if (builtin) {
        if (listing.mode) assert.equal(mode, "normal")
        if (listing.expectModel) assert.equal(model, listing.expectModel)
        const input = builtin === "WebSearch" ? { query: "native search" } : { prompt: "test image" }
        update({ sessionUpdate: "tool_call", toolCallId: "native", name: builtin, status: "pending" })
        update({ sessionUpdate: "tool_call_update", toolCallId: "foreign", name: builtin, status: "failed", rawInput: input })
        update({ sessionUpdate: "tool_call_update", toolCallId: "native", status: "in_progress", rawInput: input })
        let text = "**First result**\n  URL: https://example.org/one\n\n  First snippet.\n---\n**Next result**\n  URL: https://example.org/two\n Second snippet.\nFound 2 results"
        if (builtin === "GenerateImage") {
          const refs = JSON.parse(readFileSync(join(process.cwd(), "references.json")))
          if (!refs.length) assert.ok(content.includes("Omit the references parameter."))
          for (const ref of refs) assert.ok(readFileSync(ref).length)
          const guard = settings.hooks.PreToolUse.find(entry => entry.matcher === "GenerateImage").hooks[0]
          assert.equal(guard.args, undefined)
          const run = references => spawnSync(guard.command, {
            shell: true, input: JSON.stringify({ tool_input: { ...input, references, quality: "high", size: "1024x1024", aspect_ratio: "1:1" } }),
          }).status
          assert.equal(run(refs), 0)
          assert.equal(run([...refs, "unauthorized.png"]), 2)
          const dir = join(process.env.FACTORY_HOME_OVERRIDE, ".factory", "generated-images")
          mkdirSync(dir, { recursive: true })
          if (content.includes("pair of images")) {
            appendFileSync(join(dir, "started"), "1")
            while (readFileSync(join(dir, "started"), "utf8").length < 2) await new Promise(resolve => setTimeout(resolve, 10))
          }
          const missing = content.includes("missing output")
          const dest = join(dir, missing ? "private-missing-file.png" : String(process.pid) + ".image")
          if (content.includes("symlink output")) {
            const target = join(dir, "target.png")
            writeFileSync(target, Buffer.from("89504e470d0a1a0a00", "hex"))
            symlinkSync(target, dest)
          } else if (!missing) writeFileSync(dest, Buffer.from(content.includes("webp output") ? "524946460400000057454250" : "89504e470d0a1a0a00", "hex"))
          text = "Saved to: " + dest
        }
        update({ sessionUpdate: "tool_call_update", toolCallId: "native", status: "completed", rawInput: listing.finalInput, rawOutput: { text } })
        reply({ id, result: { stopReason: "end_turn" } })
        break
      }
      if (waitingForTool) { steer = { id, content }; break }
      promptId = id
      if (content.includes("env-probe")) {
        update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify({
          home: process.env.HOME,
          factoryHome: process.env.FACTORY_HOME_OVERRIDE,
          magpieSecret: process.env.MAGPIE_SECRET ?? null,
          folderTrust: process.env.FACTORY_REQUIRE_FOLDER_TRUST ?? null,
        }) } })
        reply({ id, result: { stopReason: "end_turn" } })
        break
      }
      if (content.includes("rate-limit-retry-after")) {
        reply({ id, error: { code: -32603, message: "Too many requests", data: { status: 429, retryAfter: 42 } } })
        break
      }
      if (content.includes("check effort high")) assert.equal(effort ?? defaultEffort, "high")
      else if (content.includes("check effort")) assert.equal(effort ?? defaultEffort, "low")
      if (content.includes("stream-then-end")) {
        // Output keeps coming for 1.5 seconds before the turn ends.
        void (async () => {
          for (let i = 0; i < 30; i++) {
            await new Promise(resolve => setTimeout(resolve, 50))
            update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "x" } })
          }
          reply({ id, result: { stopReason: "end_turn" } })
        })()
        break
      }
      if (content.includes("update-then-wait")) {
        void new Promise(resolve => setTimeout(resolve, 100)).then(() => update({ sessionUpdate: "usage_update", used: 1, size: 250000 }))
        break
      }
      if (content.includes("wait-until-abort")) break
      if (content.includes("crash-now")) process.exit(3)
      if (content.includes("split-limit")) {
        process.stderr.write("HTTP 4")
        await new Promise(resolve => setTimeout(resolve, 50))
        process.stderr.write("29 for " + process.env.FACTORY_API_KEY + "\nUnknown tool identifier\n", () => process.exit(1))
        break
      }
      if (content.includes("invalid-option")) {
        reply({ id, error: { code: -32602, message: "The rate limit option is forbidden here" } })
        break
      }
      if (content.includes("stderr-limit")) {
        process.stderr.write("HTTP 429 for " + process.env.FACTORY_API_KEY + "\n", () => process.exit(1))
        break
      }
      if (content.includes("structured-denial")) {
        reply({ id, error: { code: -32000, message: "Rejected " + process.env.FACTORY_API_KEY, data: { status: 403 } } })
        break
      }
      if (content.includes("fail-now")) { reply({ id, error: { code: -32603, message: "Prompt failed" } }); break }
      if (content.includes("fail-mid-stream")) {
        update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "partial" } })
        setTimeout(() => reply({ id, error: { code: -32603, message: "Mid-stream failure" } }), 20)
        break
      }
      if (tools.length && !content.includes('"tool_result":')) {
        const { name, inputSchema } = tools[0]
        assert.equal(inputSchema.type, "object")
        const qualified = serverName + "__" + name
        assert.match("mcp__" + serverName + "__" + name, /^[a-zA-Z0-9_-]{1,64}$/)
        if (content.includes("check qualified names")) assert.ok(content.includes(qualified))
        if (content.includes("oversized thinking")) {
          for (let i = 0; i < 52; i++) update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "x".repeat(10000) } })
        }
        const matcher = new RegExp(settings.hooks.PreToolUse[0].matcher)
        assert.equal(matcher.test("Execute"), true)
        assert.equal(matcher.test(serverName + "___" + name), false)
        const scripted = content.includes("script-only read")
        const askPermission = (id, name) => reply({ id, method: "session/request_permission", params: {
          sessionId: "s", toolCall: { name }, options: [{ kind: "allow_once", optionId: "once" }],
        } })
        if (scripted) {
          // Droid 1.40 checks the wrapper and each nested tool independently.
          if (["Script", "ToolSearch", qualified].some(n => matcher.test(n))) {
            update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Tool execution blocked by hook" } })
            reply({ id, result: { stopReason: "end_turn" } })
            break
          }
          assert.ok(content.includes("tools.mcp." + serverName))
          askPermission(92, "Script")
          askPermission(93, "Read")
        }
        const permission = new Promise(resolve => { approved = resolve })
        askPermission(91, scripted ? qualified : serverName + "___" + name)
        const run = async () => {
          await permission
          waitingForTool = true
          if (content.includes("meter steps")) writeUsage(100, 12, 50)
          const call = word => ask("tools/call", { name, arguments: scripted ? { file_path: "sample.txt" } : { word } })
          if (content.includes("cancel the waiting relay")) {
            writeUsage(100, 12, 50)
            const pending = call("lime")
            await waitForFile("cancel-now")
            writeUsage(115, 19, 82)
            mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: seq } }) + "\n")
            return pending
          }
          if (content.includes("acp timeout without name")) {
            update({ sessionUpdate: "tool_call", toolCallId: "client-tc", name: "mcp__" + serverName + "__" + name, status: "in_progress" })
            const pending = call("lime")
            await waitForFile("timeout-now")
            update({ sessionUpdate: "tool_call_update", toolCallId: "client-tc", status: "failed",
              content: [{ type: "content", content: { type: "text", text: "MCP error -32001: Request timed out" } }] })
            return pending
          }
          if (content.includes("bash-cd-prefix") || content.includes("bash-cd-no-workdir")) {
            if (content.includes("bash-cd-prefix")) assert.ok(content.includes("do not prepend redundant cd commands in Bash"))
            const res = await ask("tools/call", { name, arguments: { command: "cd /private/tmp/demo-work && ls -la" } })
            waitingForTool = false
            update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "MCP returned " + JSON.stringify(res) } })
            reply({ id, result: { stopReason: "end_turn" } })
            return
          }
          if (content.includes("strict-four-invalid")) {
            for (let i = 0; i < 4; i++) {
              const res = await ask("tools/call", { name, arguments: { command: "echo hi", riskLevel: "low", summary: "run echo" } })
              assert.equal(res.isError, true)
            }
            return
          }
          if (content.includes("strict-four-steps")) {
            let last
            for (let step = 1; step <= 4; step++) {
              const rejected = await ask("tools/call", { name, arguments: { command: "echo " + step, riskLevel: "low" } })
              assert.equal(rejected.isError, true)
              last = await ask("tools/call", { name, arguments: { command: "echo " + step } })
            }
            waitingForTool = false
            update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "All 4 steps " + JSON.stringify(last) } })
            reply({ id, result: { stopReason: "end_turn" } })
            return
          }
          if (content.includes("strict-extra-args")) {
            const rejected = await ask("tools/call", { name, arguments: { command: "echo hi", riskLevel: "low", summary: "run echo" } })
            assert.equal(rejected.isError, true)
            assert.ok(rejected.content[0].text.includes("riskLevel"))
            assert.ok(rejected.content[0].text.includes("summary"))
            const valid = await ask("tools/call", { name, arguments: { command: "echo hi" } })
            waitingForTool = false
            update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Corrected " + JSON.stringify(valid) } })
            reply({ id, result: { stopReason: "end_turn" } })
            return
          }
          const values = content.includes("parallel tools") ? await Promise.all([call("lime"), call("pear")]) : [await call("lime")]
          const first = values.length === 1 ? values[0] : { content: values.map(v => v.content[0]) }
          if (content.includes("fail after receipt")) {
            reply({ id, error: { code: -32603, message: "Prompt failed after tool result" } })
            return
          }
          let result = first
          if (content.includes("two calls")) result = await ask("tools/call", { name, arguments: { word: first.content[0].text } })
          if (content.includes("meter steps")) {
            await new Promise(resolve => setTimeout(resolve, 100))
            writeUsage(110, 15, 120)
          }
          waitingForTool = false
          update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "MCP returned " + JSON.stringify(result) + (steer?.content || "") } })
          if (steer) { reply({ id: steer.id, result: { stopReason: "end_turn" } }); steer = undefined }
          reply({ id, result: { stopReason: "end_turn" } })
        }
        void run().catch(() => {})
        break
      }
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "foreign" } }, "elsewhere")
      update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking" } })
      if (content.includes("oversized text")) {
        for (let i = 0; i < 52; i++) update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "x".repeat(10000) } })
      }
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: model + ":" + content.slice(-100) } })
      reply({ id: 90, method: "session/request_permission", params: { sessionId: "s", options: [] } })
      break
    }
    case undefined:
      if (id === 91) { assert.deepEqual(result.outcome, { outcome: "selected", optionId: "once" }); approved(); break }
      if (id === 92 || id === 93) { assert.equal(result.outcome.outcome, "cancelled"); break }
      assert.equal(id, 90)
      assert.deepEqual(result, { outcome: { outcome: "cancelled" } })
      reply({ id: promptId, result: { stopReason: "end_turn", usage: { inputTokens: 9, outputTokens: 4 } } })
      break
  }
}

mcp?.stdin.end()
