import { randomUUID } from "node:crypto"
import { basename } from "node:path"
import { takeCheckpoint, saveCheckpoint } from "./checkpoint.mjs"
import { accountScope, connect, failure, toolWait, workspaceReleased } from "./acp.mjs"
import { contentParts, messagesResponse, promptParts, hasPrefill, replayPrompt } from "./messages.mjs"
import { untilAborted, runtimeHome } from "./platform.mjs"
import { promptTimeout, sessionSettings } from "./session.mjs"
import { sessionMeter } from "./usage.mjs"
import { canonical, captureReply, digest, history, normalizeToolInput, withoutCacheHint } from "./history.mjs"

// Validate arguments against strict client schemas (additionalProperties: false
// or missing required keys) so Droid self-corrects inside the same ACP turn
// instead of sending invalid parameters like Bash.riskLevel to the client.
function validateToolInput(spec, input) {
  const schema = spec?.inputSchema
  if (!schema || typeof schema !== "object") return undefined
  const props = schema.properties && typeof schema.properties === "object" ? schema.properties : {}
  const problems = []
  if (Array.isArray(schema.required)) {
    const missing = schema.required.filter(k => typeof k === "string" && (!Object.hasOwn(input, k) || input[k] === undefined))
    if (missing.length) problems.push("missing required parameter(s): " + missing.join(", "))
  }
  if (schema.additionalProperties === false && !schema.patternProperties) {
    const extra = Object.keys(input).filter(k => !Object.hasOwn(props, k))
    if (extra.length) {
      const allowed = Object.keys(props)
      problems.push("unexpected parameter(s): " + extra.join(", ") +
        (allowed.length ? " (allowed: " + allowed.join(", ") + ")" : " (no parameters allowed)"))
    }
  }
  if (!problems.length) return undefined
  return `Invalid arguments for ${spec.name}: ${problems.join("; ")}. Retry using only parameters declared by the tool schema.`
}

function compatibleBatchInputs(emittedCalls, receivedCalls, historyOpts) {
  if (!Array.isArray(emittedCalls) || !emittedCalls.length) return true
  const byId = new Map(receivedCalls.map(c => [c.id, c]))
  return emittedCalls.every(emitted => {
    const received = byId.get(emitted.id)
    if (!received || received.name !== emitted.name) return false
    return canonical(normalizeToolInput(emitted.name, emitted.input ?? {}, historyOpts)) ===
      canonical(normalizeToolInput(received.name, received.input ?? {}, historyOpts))
  })
}

// A result can share a user message with text, or arrive in a separate message.
function continuation(messages) {
  const prefill = hasPrefill(messages)
  const prior = prefill ? messages.slice(0, -1) : messages
  const end = prior.findLastIndex(m => m.role === "assistant") + 1
  const calls = messages[end - 1]?.content
  const receivedCalls = Array.isArray(calls) ? calls.filter(b => b?.type === "tool_use") : []
  const ids = new Set(receivedCalls.map(b => b.id))
  const results = new Map()
  const companions = messages.slice(end).map(m => {
    if (m.role !== "user" || !Array.isArray(m.content)) return m
    const content = m.content.filter(b => {
      if (b?.type !== "tool_result") return true
      if (ids.size && !ids.has(b.tool_use_id)) throw failure(400, "tool_result does not match the preceding tool_use.")
      if (results.has(b.tool_use_id)) throw failure(400, "Duplicate tool_result ID.")
      const parts = contentParts(b.content ?? "", true)
      results.set(b.tool_use_id, { content: parts.length ? parts : [{ type: "text", text: "" }], isError: !!b.is_error })
      return false
    })
    return { ...m, content }
  })
  if (results.size && ids.size && results.size !== ids.size) throw failure(400, "Return a result for every tool_use in the batch.")
  return { prefix: messages.slice(0, end), hasToolCalls: ids.size > 0, receivedCalls, results, extra: promptParts(companions, prefill) }
}

const ttl = 120_000
const maxSessions = () => {
  const n = Number(process.env.FACTORY_DROID_MAX_SESSIONS)
  return Number.isSafeInteger(n) && n >= 1 && n <= 64 ? n : 16
}
// Sessions own a process. Completed HTTP replies only retain bounded data.
const suspended = new Map()
const replies = new Map()
const delivered = new Map()
const running = new Map()

function take(map, key) {
  const entry = map.get(key)
  if (entry) { clearTimeout(entry.timer); map.delete(key) }
  return entry
}

function retain(map, key, entry, limit, lifetime = ttl) {
  function evict(k) { take(map, k)?.turn?.close() }
  evict(key)
  while (map.size >= limit) {
    const idle = map === suspended && [...map].find(([, item]) => !item.calls)
    evict(idle ? idle[0] : map.keys().next().value)
  }
  entry.timer = setTimeout(() => evict(key), lifetime)
  entry.timer.unref()
  map.set(key, entry)
}

function nativeTurn(key, tools, restore) {
  const queue = [], callers = new Set(), activeToolCalls = new Set(), schemaRetries = new Map()
  const settings = sessionSettings()
  let needsInstructions = !restore || tools.length > 0
  let wake, sessionId, images, closed, meter, canSteer, steering, resumable, selection
  function enqueue(event) {
    if (closed) return
    queue.push(event)
    wake?.()
  }
  const rpc = connect({ key, tools, restore, onCall(uuid, { name, input }) {
    if (closed) throw closed
    const spec = tools.find(t => t.name === name)
    if (!spec || !input || Array.isArray(input) || typeof input !== "object") throw failure(502, "Invalid Droid tool call.")
    const problem = validateToolInput(spec, input)
    if (problem) {
      const attempts = schemaRetries.get(name) ?? 0
      if (attempts >= 3) {
        const error = failure(502, problem)
        close(error)
        throw error
      }
      schemaRetries.set(name, attempts + 1)
      return Promise.resolve({ content: [{ type: "text", text: problem }], isError: true })
    }
    schemaRetries.delete(name)
    return new Promise((resolve, reject) => {
      callers.add(reject)
      rpc.waitForTools(true)
      enqueue({ tool: { type: "tool_use", id: "toolu_" + uuid, name, input }, deliver(result) {
        callers.delete(reject)
        if (!callers.size) rpc.waitForTools(false)
        resolve(result)
      } })
    })
  }, onUpdate(update) {
    if (update.sessionUpdate === "config_option_update") return settings.update(update)
    if (update.sessionUpdate === "tool_call" && update.toolCallId && rpc.bridgeNames.has(update.name)) {
      activeToolCalls.add(update.toolCallId)
      return
    }
    if (update.sessionUpdate === "tool_call_update") {
      const matched = update.name ? rpc.bridgeNames.has(update.name) : activeToolCalls.has(update.toolCallId)
      if (update.status === "completed" || update.status === "failed") activeToolCalls.delete(update.toolCallId)
      // The ACP failure can arrive before the relay's cancellation notification.
      const detail = update.rawOutput?.text ?? (Array.isArray(update.content) ? update.content.find(c => c.content?.type === "text")?.content.text : undefined)
      if (callers.size && matched && update.status === "failed" && /Request timed out/i.test(detail)) {
        return close(failure(504, "Droid timed out waiting for a client tool."))
      }
    }
    if (update.content?.type !== "text") return
    const kind = { agent_message_chunk: "text", agent_thought_chunk: "thinking" }[update.sessionUpdate]
    if (kind) enqueue({ kind, text: update.content.text })
  } })
  function close(error = failure(502, "Droid session closed.")) {
    if (closed) return
    closed = error
    // Keep the disk checkpoint. A late result must resume or replay rather
    // than resolve a callback whose MCP request has already gone away.
    for (const [id, entry] of suspended) if (entry.turn === turn) take(suspended, id)
    for (const reject of callers) reject(error)
    callers.clear()
    rpc.close(error)
    wake?.()
  }
  function checkImages(parts) {
    if (!images && parts.some(p => p.type === "image")) throw failure(400, "This Droid CLI does not accept images over ACP.")
  }
  const turn = {
    close,
    preserveSession(keep = true) { rpc.preserveSession(keep) },
    get alive() { return !closed && !rpc.ended },
    get canSteer() { return canSteer },
    // Settle the old process before the next prompt establishes a new
    // baseline. These counts belong to the reply even if resume fails.
    previousUsage() {
      meter = sessionMeter(rpc.cwd, restore.id, restore.usage, rpc.home)
      return meter.read(undefined, { wait: false })
    },
    steer(prompt) {
      // Droid acknowledges a concurrent prompt after the native turn ends.
      // Release the MCP result immediately after writing the new instruction.
      checkImages(prompt)
      const acknowledgement = rpc.request("session/prompt", { sessionId, prompt }, promptTimeout)
      steering = Promise.all([steering, acknowledgement]).then(() => {}, close)
      if (rpc.ended) throw failure(502, "Droid closed before accepting the instructions.")
    },
    async open() {
      const caps = await rpc.initialize()
      images = caps.promptCapabilities?.image
      canSteer = caps._meta?.factory?.promptWhileRunning === true
      resumable = !!caps.sessionCapabilities?.resume
      if (restore && !resumable) throw failure(502, "Droid cannot resume this session.")
      const session = await rpc.newSession()
      sessionId = session.sessionId
      meter ??= sessionMeter(rpc.cwd, sessionId, undefined, rpc.home)
      selection = await settings.open(rpc, session)
    },
    checkpoint() {
      if (!resumable) return
      rpc.preserveSession(true)
      return { id: sessionId, dir: basename(rpc.cwd), server: rpc.serverName, home: rpc.home, usage: meter.snapshot() }
    },
    configure(model, effort, options) { return selection.configure(model, effort, options) },
    prompt(parts, required, workDir) {
      checkImages(parts)
      schemaRetries.clear()
      if (needsInstructions) {
        needsInstructions = false
        const names = new Set(tools.map(t => t.name))
        const instruction = tools.length
          ? "Use only the caller's MCP tools for actions, including file and shell operations. Droid's host tools are disabled. " +
            (workDir ? "This process runs in an isolated relay directory; caller tools already run in workspace " + JSON.stringify(workDir) + " (do not prepend redundant cd commands in Bash). " : "") +
            (names.has("Bash") ? "Run shell commands with the client's Bash. " : "") +
            (names.has("TaskOutput") ? "For an existing background job, check TaskOutput before starting any more work on it. " : "") +
            (names.has("TaskCreate") && names.has("TaskUpdate") ? "Track tasks with the client's TaskCreate and TaskUpdate. " : "") +
            `For direct calls, load the qualified names with ToolSearch (${rpc.qualifiedNames.join(", ")}). ` +
            `In Script mode, replace NAME with the tool name after ${rpc.serverName}__. ` +
            `Use await tools.ToolSearch({query: "select:tools.mcp.${rpc.serverName}.NAME"}) then text(await tools.mcp.${rpc.serverName}["NAME"](args)). ` +
            (required ? "A caller tool is required for this turn." : "")
          : "Answer the user's request directly. No tools are available."
        parts = [{ type: "text", text: instruction }, ...parts]
      }
      meter.begin()
      steering = undefined
      rpc.request("session/prompt", { sessionId, prompt: parts }, promptTimeout).then(async result => {
        if (callers.size) throw failure(502, "Droid ended a prompt with unresolved client tools.")
        await steering
        const reason = { end_turn: "end_turn", max_tokens: "max_tokens", model_context_window_exceeded: "max_tokens", refusal: "refusal" }[result?.stopReason]
        if (!reason) throw failure(502, "Droid stopped the prompt: " + (result?.stopReason ?? "unknown reason"))
        enqueue({ reason, usage: result.usage })
      }).catch(error => callers.size ? close(error) : enqueue({ error }))
      if (rpc.ended) throw failure(502, "Droid closed before accepting the prompt.")
    },
    async read(chunk, parallel) {
      for (;;) {
        if (closed) throw closed
        if (!queue.length) {
          await new Promise(resolve => { wake = resolve })
          wake = undefined
          continue
        }
        const event = queue.shift()
        if (event.error) throw event.error
        if (!event.kind) {
          const usage = await meter.read(event.usage)
          if (closed) throw closed
          if (!event.tool) return { ...event, usage }
          const calls = [event]
          // The mailbox publishes calls from one scan together. Never wait for
          // a second call: a sequential caller needs the first result to proceed.
          while (parallel && queue[0]?.tool) calls.push(queue.shift())
          return { calls, usage, reason: "tool_use" }
        }
        chunk(event.kind, event.text)
      }
    },
  }
  return turn
}

function budgetEffort(body) {
  const type = body.thinking?.type
  if (type !== "enabled" && type !== "adaptive") return undefined
  const budget = Number(body.thinking?.budget_tokens)
  if (!Number.isFinite(budget) || budget <= 0) return undefined
  if (budget <= 4096) return "low"
  if (budget <= 12000) return "medium"
  if (budget <= 24000) return "high"
  return "xhigh"
}

function decodeWorkDir(raw) {
  if (typeof raw !== "string" || !raw.trim()) return undefined
  try { return decodeURIComponent(raw.trim()) } catch { return raw.trim() }
}

function requestContext({ key, headers, body, prepared }) {
  // Droid sets the output limit itself. Neither this limit nor cache hints
  // change the ACP prompt or the identity of a pending tool result.
  const { messages, stream, tools, tool_choice, model, output_config, reasoning_effort, cache_control, max_tokens, ...config } = body
  const disabled = body.thinking?.type === "disabled"
  const explicitEffort = disabled ? undefined : (headers.get("x-magpie-effort") || output_config?.effort || reasoning_effort)
  const inferred = !disabled && !explicitEffort ? budgetEffort(body) : undefined
  const effort = explicitEffort || inferred
  const inferredEffort = !explicitEffort && !!inferred
  const selection = { model, effort }
  const rawSession = headers.get("x-magpie-session") || ""
  const session = /^magpie-[0-9a-f]{24}$/.test(rawSession) ? "" : rawSession
  const rawWorkDir = headers.get("x-magpie-work-dir")
  const workDir = decodeWorkDir(rawWorkDir)
  const catalog = [...prepared.tools].sort((a, b) => a.name.localeCompare(b.name))
  const owner = accountScope(key)
  // Only Claude Code's generated model identity can change during /model.
  const identityLines = []
  const stripModel = value => typeof value === "string" ? value.replace(/^You are powered by the model (?:named [^\n]{1,80}?\. The exact model ID is )?\S{1,160}\.(?: Assistant knowledge cutoff is [^.\n]{1,40}\.)?$/gm, line => {
    identityLines.push(line)
    return ""
  }) : value
  const instructions = Array.isArray(config.system) ? config.system.map(withoutCacheHint) : config.system
  const system = Array.isArray(instructions) ? instructions.map(b => b?.type === "text" ? { ...b, text: stripModel(b.text) } : b) : stripModel(instructions)
  const scope = owner && digest([owner, session, headers.get("x-magpie-subagent"), rawWorkDir, { ...config, system },
    { ...output_config, effort: undefined }, catalog, prepared.required, tool_choice?.disable_parallel_tool_use])
  const historyOpts = { schemas: new Map(prepared.tools.map(t => [t.name, t.inputSchema])), workDir }
  const { prefix, hasToolCalls, receivedCalls, results, extra } = continuation(messages)
  const result = results.size > 0
  const toolScope = scope && digest([scope, selection, instructions])
  const prefixHash = scope && prefix.length ? history(prefix, historyOpts) : undefined
  const previous = prefixHash ? digest([result ? toolScope : scope, prefixHash]) : undefined
  // The step that returned the last tool calls, when this request brings no result for them.
  const unanswered = prefixHash && !result ? digest([toolScope, prefixHash]) : undefined
  const requestKey = scope && (result || session || headers.has("idempotency-key")) ? digest([toolScope, history(messages, historyOpts), headers.get("idempotency-key")]) : undefined
  return { key, home: runtimeHome(key), body, prepared, selection, inferredEffort, session, workDir, historyOpts, scope, toolScope, identityLines, prefix, receivedCalls, results, extra,
    previous, unanswered, requestKey, receiptKey: result && hasToolCalls && previous }
}

function planTurn({ home, historyOpts, selection, session, previous, unanswered, receivedCalls, results, extra, requestKey, receiptKey }) {
  const { model, effort } = selection
  const result = results.size > 0
  const match = suspended.get(previous)
  // A late result can still resume or replay this step after the process closes.
  if (unanswered) take(suspended, unanswered)?.turn.close()
  const batchMatches = !result || !match?.calls || compatibleBatchInputs(match.calls.map(c => c.tool), receivedCalls, historyOpts)
  if (result && match?.calls && !batchMatches) take(suspended, previous)?.turn.close()
  const canAnswer = result && match?.calls && batchMatches && match.calls.every(c => results.has(c.tool.id)) && (!extra.length || match.turn.canSteer)
  const receipt = receiptKey && delivered.get(receiptKey)
  // Older Droid versions replay accompanying instructions while the native callback
  // is still waiting. It may later accept the same batch without those instructions.
  const replayWithLiveCalls = result && match?.turn.alive && batchMatches && !canAnswer && !match.turn.canSteer && extra.length > 0
  const batch = replayWithLiveCalls || receipt?.liveBatch ? digest(Object.fromEntries(results)) : undefined
  const retryFailure = receipt?.failed && receipt.requestKey === requestKey
  const finishLiveBatch = canAnswer && receipt?.liveBatch && receipt.liveBatch === batch
  if ((receiptKey && running.has(receiptKey)) || (receipt && !retryFailure && !finishLiveBatch)) {
    throw failure(409, "This tool call has already received a result.")
  }
  const canContinue = !result && session && extra.length && !match?.calls
  // A live MCP callback belongs to its process. A replacement process can
  // resume the saved conversation and submit the client's completed results.
  const saved = (canContinue || result && (canAnswer || !match?.turn.alive)) &&
    takeCheckpoint(previous, home, { holdLease: !match?.turn.alive })
  const { releaseLease, ...restoreData } = saved || {}
  const prior = match?.selection ?? saved?.selection
  // Droid has no reset-to-default action for a live effort override.
  const canSelect = prior && (model !== "default" || prior.model === model) && (effort || !prior.effort)
  const byId = new Map(receivedCalls.map(c => [c.id, c]))
  const hasDigests = Array.isArray(saved?.pendingDigests)
  const savedResults = result && Array.isArray(saved?.pending) && saved.pending.length === results.size &&
    (!hasDigests || saved.pendingDigests.length === saved.pending.length) &&
    saved.pending.every((id, i) => {
      if (!results.has(id)) return false
      if (!hasDigests) return true
      const received = byId.get(id)
      return !!received && digest([received.id, received.name, normalizeToolInput(received.name, received.input ?? {}, historyOpts)]) === saved.pendingDigests[i]
    })
  const reuse = match?.turn.alive && (canAnswer || canContinue && canSelect)
  const restore = !reuse && saved && canSelect && (!result || savedResults) ? restoreData : undefined
  if (!restore) releaseLease?.()
  return { reuse, match, prior, restore, releaseLease: restore ? releaseLease : undefined,
    liveBatch: replayWithLiveCalls ? batch : undefined }
}

function lateToolPrompt(messages, prefixLength) {
  const prev = messages[prefixLength - 1]
  const calls = Array.isArray(prev?.content) ? prev.content.filter(b => b?.type === "tool_use") : []
  const tail = calls.length ? [{ role: "assistant", content: calls }, ...messages.slice(prefixLength)] : messages.slice(prefixLength)
  return [{ type: "text", text: "The client already executed these tool calls. Continue from the following results.\n" },
    ...promptParts(tail)]
}

async function startTurn(context, plan, active, signal) {
  const { key, body, prepared, previous, selection, inferredEffort, results, extra, prefix, identityLines, workDir } = context
  const { model, effort } = selection
  const { reuse, match, prior, restore } = plan
  signal.throwIfAborted()
  if (reuse) {
    active.turn = take(suspended, previous).turn
    active.turn.preserveSession(false)
  }
  if (reuse && results.size) {
    if (extra.length) active.turn.steer(extra)
    for (const call of match.calls) call.deliver(results.get(call.tool.id))
    active.submitted = true
    return
  }
  let continued = !!reuse
  let configured = false
  if (!active.turn && restore) {
    let opened = false
    try {
      await untilAborted(workspaceReleased(restore.dir), signal)
      signal.throwIfAborted()
      active.turn = nativeTurn(key, prepared.tools, restore)
      active.previousUsage = await active.turn.previousUsage()
      await active.turn.open()
      opened = true
      await active.turn.configure(model, effort, { inferred: inferredEffort })
      continued = true
      configured = true
    } catch (error) {
      active.turn?.close()
      active.turn = undefined
      signal.throwIfAborted()
      if ([401, 403, 429, 503].includes(error?.status)) {
        saveCheckpoint(previous, restore)
        throw error
      }
      if (opened && error?.status === 400) throw error
    }
  }
  if (!active.turn) {
    active.turn = nativeTurn(key, prepared.tools)
    await active.turn.open()
  }
  if (!configured) await active.turn.configure(model, effort, { inferred: inferredEffort })
  signal.throwIfAborted()
  if (continued && model !== prior?.model && identityLines.length) {
    extra.unshift({ type: "text", text: "\nSystem instructions:\n" + identityLines.join("\n") })
  }
  let prompt = continued ? extra : replayPrompt(body, prepared)
  if (continued && results.size) {
    // A resumed MCP server has no callback from the previous process.
    prompt = lateToolPrompt(body.messages, prefix.length)
  }
  active.turn.prompt(prompt, prepared.required, workDir)
  active.submitted = !!context.receiptKey
}

async function readStep(context, active, id, signal, chunk) {
  const { body, prepared, selection, scope, session, toolScope, historyOpts, requestKey } = context
  const { turn } = active
  const keepHistory = scope && (session || prepared.tools.length)
  const reply = captureReply(keepHistory ? body.messages : undefined, historyOpts)
  const event = await turn.read((type, text) => {
    if (!text || (type === "thinking" && body.thinking?.type === "disabled")) return
    if (!signal.aborted) chunk(type, text)
    if (keepHistory || requestKey) reply.append(type, text)
  }, !body.tool_choice?.disable_parallel_tool_use)
  if (event.reason === "end_turn" && prepared.required) throw failure(502, "Droid ended its turn without calling the required tool.")
  if (active.previousUsage) {
    for (const [field, value] of Object.entries(active.previousUsage)) event.usage[field] += value
  }
  const calls = event.calls
  const answer = { reason: event.reason, tools: calls?.map(c => c.tool), usage: event.usage }
  if (scope && (calls || (session && event.reason === "end_turn"))) {
    const next = digest([calls ? toolScope : scope, reply.history(answer.tools)])
    retain(suspended, next, { turn, calls, selection }, maxSessions(), calls ? toolWait(calls) : ttl)
    const data = turn.checkpoint()
    const pendingDigests = calls?.map(c => digest([c.tool.id, c.tool.name, normalizeToolInput(c.tool.name, c.tool.input ?? {}, historyOpts)]))
    if (data) saveCheckpoint(next, { ...data, selection, pending: calls?.map(c => c.tool.id), pendingDigests })
  } else turn.close()
  if (requestKey) {
    const blocks = reply.retryBlocks(answer.tools)
    retain(replies, requestKey, blocks ? { id, blocks, answer, claimed: !active.disconnected } : {}, 32)
  }
  return answer
}

export async function runMessages(request) {
  const { body, signal } = request
  signal?.throwIfAborted()
  const context = requestContext(request)
  const { requestKey, receiptKey } = context
  const pending = running.get(requestKey)
  if (pending) {
    if (!pending.disconnected) throw failure(409, "The same request is still in progress.")
    const error = await untilAborted(pending.done, signal)
    signal?.throwIfAborted()
    if (error) throw error
  }
  const cached = replies.get(requestKey)
  if (cached) {
    if (!cached.answer) throw failure(409, "The original reply exceeds the retry cache limit.")
    return messagesResponse({ body, signal, id: cached.id, close() {}, async run(chunk) {
      for (const block of cached.blocks) chunk(block.type, block[block.type])
      const usage = cached.claimed ? undefined : cached.answer.usage
      cached.claimed = true
      return { ...cached.answer, usage }
    } })
  }
  const plan = planTurn(context)
  const { liveBatch } = plan
  let finish, timer, finished = false
  const active = { disconnected: false, done: new Promise(resolve => { finish = resolve }) }
  const http = new AbortController()
  const disconnect = () => {
    if (finished || http.signal.aborted) return
    http.abort(signal?.reason)
    if (active.submitted) {
      // The tool already has its result. Let a retry collect the same answer.
      active.disconnected = true
      timer = setTimeout(() => active.turn.close(failure(504, "Droid timed out after disconnect.")), ttl)
      timer.unref()
    } else active.turn?.close(http.signal.reason)
  }
  signal?.addEventListener("abort", disconnect, { once: true })
  if (signal?.aborted) disconnect()
  if (requestKey) running.set(requestKey, active)
  if (receiptKey) running.set(receiptKey, active)
  const finishRequest = error => {
    if (finished) return
    finished = true
    clearTimeout(timer)
    plan.releaseLease?.()
    signal?.removeEventListener("abort", disconnect)
    if (running.get(requestKey) === active) running.delete(requestKey)
    if (receiptKey && running.get(receiptKey) === active) {
      running.delete(receiptKey)
      if (active.submitted) retain(delivered, receiptKey, { requestKey, failed: !!error, liveBatch }, 64, liveBatch ? toolWait(plan.match?.calls ?? []) : ttl)
    }
    finish(error)
  }
  try {
    await startTurn(context, plan, active, http.signal)
    const id = "msg_" + randomUUID()
    return await messagesResponse({ body, id, signal, close() {}, cancel: disconnect, run(chunk) {
      const work = readStep(context, active, id, http.signal, chunk).then(
        answer => { finishRequest(); return answer },
        error => { active.turn.close(error); finishRequest(error); throw error })
      return untilAborted(work, http.signal)
    } })
  } catch (error) {
    if (!finished && !active.disconnected) { active.turn?.close(error); finishRequest(error) }
    throw error
  }
}
