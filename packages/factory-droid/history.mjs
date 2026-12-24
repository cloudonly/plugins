import { createHash } from "node:crypto"
import { join } from "node:path"

const retryBytes = 512_000
const PATH_KEY = /^(?:file_?path|path|dir|directory|cwd|workdir|target_file|notebook_path)$/i

export function canonical(value) {
  return JSON.stringify(value, (_, object) => {
    if (!object || Array.isArray(object) || typeof object !== "object") return object
    return Object.fromEntries(Object.keys(object).sort().map(key => [key, object[key]]))
  })
}

export function digest(value) {
  return createHash("sha256").update(canonical(value)).digest("hex")
}

export function normalizePath(value) {
  if (typeof value !== "string") return ""
  let s = value.trim()
  if (s.length > 1) s = s.replace(/[\\/]+$/, "")
  if (s === "/private/tmp" || s.startsWith("/private/tmp/")) s = s.slice("/private".length)
  else if (s === "/private/var" || s.startsWith("/private/var/")) s = s.slice("/private".length)
  return s
}

export function stripLeadingCd(command, workDir) {
  if (!workDir || typeof command !== "string") return command
  const match = /^\s*cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&\n]+))\s*(?:&&|;|\n)\s*([\s\S]*)$/.exec(command)
  if (!match || !match[4].trim()) return command
  const target = match[1] ?? match[2] ?? match[3]
  if (normalizePath(target) !== normalizePath(workDir)) return command
  return match[4]
}

function isDefaultEquivalent(name, key, value, schema) {
  const props = schema?.properties && typeof schema.properties === "object" ? schema.properties : undefined
  const prop = props && Object.hasOwn(props, key) && props[key] && typeof props[key] === "object" ? props[key] : undefined
  if (prop && Object.hasOwn(prop, "default")) return canonical(value) === canonical(prop.default)
  if (value === false) {
    if (key === "replace_all" && ((prop && prop.type === "boolean") || (!props && name === "Edit"))) return true
    if (prop && prop.type === "boolean" && typeof prop.description === "string" && /\bdefault(?:s\s+to)?[:=\s]+false\b/i.test(prop.description)) return true
  }
  return false
}

// Normalize only provably equivalent client canonicalizations (declared defaults,
// Edit's replace_all: false, redundant cd <workDir> &&, and matching workDir paths)
// while preserving real argument changes so edited inputs never hit stale caches.
export function normalizeToolInput(name, input, options) {
  if (!options || !input || typeof input !== "object" || Array.isArray(input)) return input
  const { schemas, workDir } = options
  const schema = schemas?.get(name)
  const out = {}
  for (const [k, raw] of Object.entries(input)) {
    if (raw === undefined) continue
    if (isDefaultEquivalent(name, k, raw, schema)) continue
    let val = raw
    if (typeof val === "string") {
      if (workDir && /^(?:command|cmd)$/i.test(k)) {
        const stripped = stripLeadingCd(val, workDir)
        if (stripped !== val) val = stripped.trim()
      } else if (PATH_KEY.test(k) && val) {
        if (workDir && !/^(?:~|\/|[A-Za-z]:[\\/])/.test(val) && !/[*?]/.test(val) && !val.split(/[\\/]/).includes("..")) {
          val = normalizePath(join(workDir, val))
        } else if (/^(?:\/|[A-Za-z]:[\\/])/.test(val)) {
          val = normalizePath(val)
        }
      }
    }
    out[k] = val
  }
  return out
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

function normalizeHistoryBlock(block, options) {
  const clean = withoutCacheHint(block)
  if (clean?.type === "tool_use" && options) {
    return { ...clean, input: normalizeToolInput(clean.name, clean.input, options) }
  }
  return clean
}

function normalized(messages, options) {
  return messages.map(m => {
    const blocks = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content
    return [m.role, blocks.filter(b => b?.type !== "thinking" && b?.type !== "redacted_thinking").map(b => normalizeHistoryBlock(b, options))]
  })
}

export const history = (messages, options) => digest(normalized(messages, options))

// Append an assistant message to the same canonical JSON used by history().
// Only needed once a reply outgrows the retry cache. A chunk boundary can
// fall between the two UTF-16 code units of a character.
function streamingHistory(messages, options) {
  const hash = createHash("sha256")
  hash.update(canonical(normalized(messages, options)).slice(0, -1))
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
        hash.update(separator + canonical(normalizeHistoryBlock(tool, options)))
        separator = ","
      }
      return hash.update("]]]").digest("hex")
    },
  }
}

export function captureReply(messages, options) {
  let bytes = 0, blocks = [], stream
  return {
    append(type, text) {
      if (!blocks) return stream?.append(type, text)
      bytes += Buffer.byteLength(text)
      if (bytes > retryBytes) {
        if (messages) {
          stream = streamingHistory(messages, options)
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
      return history([...messages, { role: "assistant", content: blocks.concat(tools) }], options)
    },
    retryBlocks(tools) {
      if (blocks && (!tools || bytes + Buffer.byteLength(JSON.stringify(tools)) <= retryBytes)) return blocks
    },
  }
}
