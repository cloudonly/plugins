import { randomUUID } from "node:crypto"
import { failure } from "./acp.mjs"

const invalid = (message) => failure(400, message)
const text = (value) => ({ type: "text", text: value })

export function contentParts(content, inToolResult = false) {
  if (typeof content === "string") return [text(content)]
  if (!Array.isArray(content)) throw invalid("Expected text or an array of message content blocks.")
  return content.flatMap((block) => {
    if (typeof block === "string") return [text(block)]
    switch (block?.type) {
      case "tool_addition":
      case "tool_removal": return [] // The request's tools array is authoritative.
      case "tool_reference":
        if (typeof block.tool_name === "string") return [text("Loaded tool: " + block.tool_name)]
        break
      case "search_result":
        return [text([block.title, block.source].filter(Boolean).join(" ") + "\n"), ...contentParts(block.content ?? "", inToolResult)]
      case "document": {
        const source = block.source
        let parts
        if (source?.type === "text" && typeof source.data === "string") parts = [text(source.data)]
        if (source?.type === "content") parts = contentParts(source.content, inToolResult)
        if (source?.type === "url" && /^https?:\/\//i.test(source.url)) parts = [text("Document URL (contents not attached): " + source.url)]
        if (source?.type === "base64" && typeof source.data === "string") {
          if (/^(?:text\/|application\/(?:[\w.+-]+\+)?(?:json|xml)(?:;|$))/i.test(source.media_type)) {
            try { parts = [text(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(source.data, "base64")))] }
            catch { throw invalid("Invalid UTF-8 text document.") }
          } else if (inToolResult) parts = [text("[Binary tool document omitted: " + source.media_type + "]")]
        }
        if (!parts) throw invalid("Droid requires document text, a URL, or pages supplied as images.")
        return block.title ? [text(block.title + "\n"), ...parts] : parts
      }
      case "text":
        if (typeof block.text === "string") return [text(block.text)]
        break
      case "image":
        if (block.source?.type === "base64" && block.source.data && block.source.media_type) {
          return [{ type: "image", data: block.source.data, mimeType: block.source.media_type }]
        }
        break
      case "tool_use":
      case "server_tool_use":
      case "mcp_tool_use":
        if (typeof block.id !== "string" || !block.id || typeof block.name !== "string" || !block.name) break
        return [text(JSON.stringify({ [block.type]: block.name, id: block.id, input: block.input }))]
      case "tool_result":
        if (typeof block.tool_use_id !== "string" || !block.tool_use_id) throw invalid("tool_result requires a tool_use_id.")
        return [text(JSON.stringify({ tool_result: block.tool_use_id, is_error: !!block.is_error })), ...contentParts(block.content ?? "", true)]
      case "web_search_tool_result":
      case "web_fetch_tool_result":
      case "mcp_tool_result": {
        if (typeof block.tool_use_id !== "string" || !block.tool_use_id) break
        const header = text(JSON.stringify({ [block.type]: block.tool_use_id, is_error: !!block.is_error }))
        if (typeof block.content === "string") return [header, text(block.content)]
        if (Array.isArray(block.content)) {
          const items = block.content.map(item => typeof item === "string" ? item
            : item?.type === "text" && typeof item.text === "string" ? item.text
            : JSON.stringify(item))
          return [header, text(items.join("\n"))]
        }
        return [header, text(JSON.stringify(block.content ?? ""))]
      }
      case "thinking":
      case "redacted_thinking": return []
    }
    throw invalid(`Unsupported message content: ${block?.type ?? "unknown"}.`)
  })
}

export function messageParts(message) {
  if (!["user", "assistant", "system", "developer"].includes(message?.role)) throw invalid("Unknown message role.")
  const parts = contentParts(message.content)
  return parts.length ? [text(`\n${message.role}:\n`), ...parts] : []
}

export function hasPrefill(messages) {
  const last = messages.at(-1)
  return last?.role === "assistant" && (typeof last.content === "string" ||
    Array.isArray(last.content) && last.content.length > 0 && last.content.every(b => b?.type === "text"))
}

export function promptParts(messages, prefill = hasPrefill(messages)) {
  return messages.flatMap((m, i) => prefill && i === messages.length - 1
    ? [text("\nContinue the following assistant response from its last character. Return only the continuation.\n"), ...contentParts(m.content)]
    : messageParts(m))
}

// Drop whole rounds first. A single long task can also shed older tool
// steps, but never split a batch from its results or drop its original goal.
export function replayPrompt(body, prepared) {
  const size = parts => parts.reduce((n, p) => n + Buffer.byteLength(p.text ?? p.data ?? ""), 0)
  const configured = Number(process.env.FACTORY_DROID_REPLAY_BYTES)
  const budget = Number.isSafeInteger(configured) && configured > 0 ? configured : 4 * 1024 * 1024
  let bytes = size(prepared.prompt)
  if (bytes <= budget) return prepared.prompt
  const rounds = []
  const usesTool = m => m.role === "assistant" && Array.isArray(m.content) && m.content.some(b => b?.type === "tool_use")
  const hasResult = m => m.role === "user" && Array.isArray(m.content) && m.content.some(b => b?.type === "tool_result")
  // Instructions may surround a batch. Without any result before the next
  // assistant message, the user has moved on from an unanswered call.
  function answered(index) {
    for (let i = index + 1; i < body.messages.length; i++) {
      const m = body.messages[i]
      if (m.role === "assistant") break
      if (hasResult(m)) return true
    }
    return false
  }
  let current = [], inToolBatch = false
  for (const [i, m] of body.messages.entries()) {
    if (m.role === "assistant") inToolBatch = usesTool(m) && answered(i)
    if (m.role === "user" && !inToolBatch && !hasResult(m)) {
      if (current.length) rounds.push(current)
      current = []
    }
    current.push(m)
  }
  const system = body.system ? [text("\nSystem instructions:\n"), ...contentParts(body.system)] : []
  const note = text("\n[Earlier exchanges were omitted to fit the replay budget.]\n")
  const imageNote = text("\n[Earlier image omitted to fit the replay budget.]\n")
  const goal = new Set()
  const firstCall = current.findIndex(usesTool)
  if (firstCall >= 0 && firstCall !== current.findLastIndex(usesTool)) {
    for (const m of current.slice(0, firstCall)) goal.add(m)
    let step = 0
    for (let i = firstCall; i < current.length; i++) {
      if (!usesTool(current[i])) continue
      if (i > step) rounds.push(current.slice(step, i))
      step = i
    }
    current = current.slice(step)
  }
  const rendered = rounds.map(round => round.map(m => ({ m, parts: messageParts(m) })))
  // Strip earlier images before dropping entire conversation rounds so a
  // past screenshot does not wipe out surrounding text context.
  if (bytes > budget) {
    const imageNoteBytes = size([imageNote])
    for (const round of rendered) {
      for (const item of round) {
        if (bytes <= budget) break
        item.parts = item.parts.map(part => {
          if (part.type !== "image" || bytes <= budget) return part
          const saved = Buffer.byteLength(part.data ?? "") - imageNoteBytes
          if (saved <= 0) return part
          bytes -= saved
          return imageNote
        })
      }
    }
  }
  const replay = [...system]
  const noteBytes = size([note])
  let dropped = [], droppedBytes = 0
  function flush() {
    if (!dropped.length) return
    if (droppedBytes > noteBytes) {
      replay.push(note)
      bytes -= droppedBytes - noteBytes
    } else replay.push(...dropped)
    dropped = []
    droppedBytes = 0
  }
  for (const round of rendered) {
    // Decide once per batch. Never replace a gap smaller than the omission note.
    const drop = bytes - Math.max(0, droppedBytes - noteBytes) > budget
    if (!drop) flush()
    for (const { m, parts } of round) {
      if (!drop || goal.has(m) || m.role === "system" || m.role === "developer") {
        flush()
        replay.push(...parts)
      } else {
        dropped.push(...parts)
        droppedBytes += size(parts)
      }
    }
  }
  flush()
  return [...replay, ...promptParts(current)]
}

const HOSTED_SERVER_TOOL = /^(?:web_search|web_fetch|code_execution|tool_search_tool)(?:_\d{8}|_latest)?$/
const BUILTIN_CLIENT_SCHEMAS = [
  [/^bash(?:_\d{8}|_latest)?$/, { type: "object", properties: { command: { type: "string" }, restart: { type: "boolean" } } }],
  [/^(?:text_editor|str_replace_(?:based_)?edit_tool)(?:_\d{8}|_latest)?$/, { type: "object", properties: { command: { type: "string" }, path: { type: "string" } } }],
]

function normalizeTool(tool) {
  if (typeof tool?.name !== "string" || !tool.name.trim()) throw invalid("Droid requires named tools with an object input_schema.")
  if (typeof tool.type === "string" && !tool.input_schema) {
    if (HOSTED_SERVER_TOOL.test(tool.type)) return null
    const builtin = BUILTIN_CLIENT_SCHEMAS.find(([re]) => re.test(tool.type))
    if (builtin) return { name: tool.name, description: tool.description ?? "", inputSchema: builtin[1] }
  }
  const schema = tool.input_schema
  if (schema && typeof schema === "object" && !Array.isArray(schema) && schema.type === undefined && schema.properties && typeof schema.properties === "object") {
    return { name: tool.name, description: tool.description ?? "", inputSchema: { type: "object", ...schema } }
  }
  if (schema?.type !== "object") throw invalid("Droid requires named tools with an object input_schema.")
  return { name: tool.name, description: tool.description ?? "", inputSchema: schema }
}

export function prepare(body) {
  if (typeof body?.model !== "string" || !body.model.trim()) throw invalid("A model ID is required.")
  if (!Array.isArray(body.messages) || !body.messages.length) throw invalid("messages must be a non-empty array.")
  const choice = body.tool_choice?.type ?? "auto"
  if (!["none", "auto", "any", "tool"].includes(choice)) throw invalid("Unsupported tool_choice.")
  if (body.tools != null && !Array.isArray(body.tools)) throw invalid("tools must be an array.")
  const names = new Set()
  for (const tool of body.tools ?? []) {
    if (names.has(tool?.name)) throw invalid("Duplicate tool name.")
    names.add(tool?.name)
  }
  const tools = (body.tools ?? [])
    .filter((tool) => choice !== "none" && (choice !== "tool" || tool?.name === body.tool_choice.name))
    .map(normalizeTool)
    .filter(Boolean)
  const required = choice === "tool" || choice === "any"
  if (required && !tools.length) throw invalid("The required tool is missing from tools.")
  const prompt = (body.system ? [text("\nSystem instructions:\n"), ...contentParts(body.system)] : []).concat(promptParts(body.messages))
  return { prompt, tools, required }
}

export function estimateTokens({ prompt, tools }) {
  // Approximate text from UTF-8 bytes. Image cost depends on the model and size.
  const bytes = prompt.reduce((total, part) => total + (part.type === "image" ? 6400 : Buffer.byteLength(part.text)), 0)
  return Math.max(1, Math.ceil((bytes + Buffer.byteLength(JSON.stringify(tools))) / 4))
}

export function errorBody(error) {
  const type = ({ 400: "invalid_request_error", 401: "authentication_error", 403: "permission_error", 429: "rate_limit_error" })[error.status] ?? "api_error"
  return { type: "error", error: { type, message: error.message || String(error) } }
}

function streamStartMs() {
  const raw = Number(process.env.FACTORY_DROID_STREAM_START_MS)
  return Number.isFinite(raw) && raw > 0 ? raw : 15_000
}

// Translate a single sequence of ACP chunks for both Anthropic transports.
// Streaming responses defer HTTP 200 headers until the first emitted chunk,
// turn completion, or startMs so immediate 429/401/5xx errors keep their HTTP
// status and headers (e.g. Retry-After, X-Magpie-Sign-In) for gateway routing.
export function messagesResponse({ body, signal, run, close, cancel = close, id = "msg_" + randomUUID(), keepaliveMs = 15_000, startMs = streamStartMs() }) {
  const encoder = new TextEncoder()
  const message = { id, type: "message", role: "assistant", model: body.model,
    content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } }
  let controller, active, index = -1, cancelled = false, keepalive, startTimer, committed = false
  let resolveReady, rejectReady
  const ready = body.stream ? new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject }) : null
  const stream = body.stream ? new ReadableStream({
    start(c) { controller = c },
    cancel: disconnect,
  }) : null
  function stopStartTimer() {
    if (!startTimer) return
    clearTimeout(startTimer)
    startTimer = undefined
  }
  function stopKeepalive() {
    if (!keepalive) return
    clearInterval(keepalive)
    keepalive = undefined
  }
  function startKeepalive() {
    if (!controller || cancelled || !committed || !(keepaliveMs > 0)) return
    stopKeepalive()
    keepalive = setInterval(() => {
      if (!controller || cancelled) return stopKeepalive()
      try { controller.enqueue(encoder.encode(": ping\n\n")) } catch { disconnect() }
    }, keepaliveMs)
    keepalive.unref?.()
  }
  function commit() {
    if (!body.stream || committed || cancelled) return
    committed = true
    stopStartTimer()
    resolveReady(new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } }))
    emit("message_start", { message })
  }
  function disconnect() {
    if (cancelled) return
    cancelled = true
    stopStartTimer()
    stopKeepalive()
    cancel()
  }
  function emit(type, fields) {
    if (!controller || cancelled) return
    const data = encoder.encode(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`)
    try {
      controller.enqueue(data)
      startKeepalive()
    } catch { disconnect() }
  }
  function stopBlock() {
    if (active) emit("content_block_stop", { index })
    active = undefined
  }
  function startBlock(block) {
    stopBlock()
    active = block
    index++
    if (!body.stream) message.content.push(block)
    emit("content_block_start", { index, content_block: block })
  }
  function chunk(type, value) {
    if (!value) return
    if (type === "thinking" && body.thinking?.type === "disabled") return
    if (body.stream) commit()
    if (active?.type !== type) startBlock({ type, [type]: "" })
    if (!body.stream) active[type] += value
    emit("content_block_delta", { index, delta: { type: type + "_delta", [type]: value } })
  }
  async function respond() {
    try {
      const { reason, usage, tools = [] } = await run(chunk)
      signal?.throwIfAborted()
      if (body.stream) commit()
      for (const tool of tools) {
        startBlock({ type: "tool_use", id: tool.id, name: tool.name, input: {} })
        if (!body.stream) active.input = tool.input
        emit("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(tool.input) } })
      }
      stopBlock()
      message.stop_reason = reason
      message.usage = { input_tokens: usage?.inputTokens ?? 0, output_tokens: usage?.outputTokens ?? 0 }
      if (usage?.cacheReadTokens) message.usage.cache_read_input_tokens = usage.cacheReadTokens
      if (usage?.cacheCreationTokens) message.usage.cache_creation_input_tokens = usage.cacheCreationTokens
      emit("message_delta", { delta: { stop_reason: reason, stop_sequence: null }, usage: message.usage })
      emit("message_stop", {})
      if (!body.stream) return Response.json(message)
    } catch (err) {
      if (!body.stream) throw err
      if (!committed) {
        stopStartTimer()
        rejectReady(err)
        return
      }
      emit("error", errorBody(err))
    } finally {
      stopStartTimer()
      stopKeepalive()
      close()
      if (controller && committed && !cancelled) {
        try { controller.close() } catch { /* The reader already closed the stream. */ }
      }
    }
  }
  if (!body.stream) return respond()
  if (startMs > 0) {
    startTimer = setTimeout(commit, startMs)
    startTimer.unref?.()
  }
  respond().catch(error => {
    if (!committed) rejectReady(error)
    else if (!cancelled) controller?.error(error)
  })
  return ready
}
