import { createHash } from "node:crypto"

const retryBytes = 512_000

function canonical(value) {
  return JSON.stringify(value, (_, object) => {
    if (!object || Array.isArray(object) || typeof object !== "object") return object
    return Object.fromEntries(Object.keys(object).sort().map(key => [key, object[key]]))
  })
}

export function digest(value) {
  return createHash("sha256").update(canonical(value)).digest("hex")
}

// Cache hints may move with the conversation. Only strip them from message
// blocks, since a tool's input can legitimately contain a cache_control field.
export function withoutCacheHint(block) {
  if (!block || typeof block !== "object") return block
  const { cache_control, ...content } = block
  if (block.type === "tool_result" && Array.isArray(block.content)) {
    content.content = block.content.map(withoutCacheHint)
  }
  return content
}

function normalized(messages) {
  return messages.map(m => {
    const blocks = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content
    return [m.role, blocks.filter(b => b?.type !== "thinking" && b?.type !== "redacted_thinking").map(withoutCacheHint)]
  })
}

export const history = messages => digest(normalized(messages))

// Append an assistant message to the same canonical JSON used by history().
// Only needed once a reply outgrows the retry cache. A chunk boundary can
// fall between the two UTF-16 code units of a character.
function streamingHistory(messages) {
  const hash = createHash("sha256")
  hash.update(canonical(normalized(messages)).slice(0, -1))
  hash.update(messages.length ? ',["assistant",[' : '["assistant",[')
  let separator = "", writing = false, carry = ""
  function endText() {
    if (!writing) return
    hash.update(JSON.stringify(carry).slice(1, -1) + '","type":"text"}')
    carry = ""
    writing = false
    separator = ","
  }
  return {
    append(type, value) {
      // Thinking separates adjacent text blocks but is excluded from history.
      if (type === "thinking") return endText()
      if (!writing) hash.update(separator + '{"text":"')
      writing = true
      const text = carry + value
      carry = /[\uD800-\uDBFF]$/.test(text) ? text.slice(-1) : ""
      hash.update(JSON.stringify(carry ? text.slice(0, -1) : text).slice(1, -1))
    },
    finish(tools) {
      endText()
      for (const tool of tools) {
        hash.update(separator + canonical(withoutCacheHint(tool)))
        separator = ","
      }
      return hash.update("]]]").digest("hex")
    },
  }
}

export function captureReply(messages) {
  let bytes = 0, blocks = [], stream
  return {
    append(type, text) {
      if (!blocks) return stream?.append(type, text)
      bytes += Buffer.byteLength(text)
      if (bytes > retryBytes) {
        if (messages) {
          stream = streamingHistory(messages)
          for (const block of blocks) stream.append(block.type, block[block.type])
          stream.append(type, text)
        }
        blocks = undefined
        return
      }
      if (blocks.at(-1)?.type === type) blocks.at(-1)[type] += text
      else blocks.push({ type, [type]: text })
    },
    history(tools = []) {
      if (stream) return stream.finish(tools)
      return history([...messages, { role: "assistant", content: blocks.concat(tools) }])
    },
    retryBlocks(tools) {
      if (blocks && (!tools || bytes + Buffer.byteLength(JSON.stringify(tools)) <= retryBytes)) return blocks
    },
  }
}
