// Droid runs this PreToolUse hook before its single native image call.
import { readFileSync } from "node:fs"
try {
  const args = JSON.parse(readFileSync(0, "utf8")).tool_input
  const allowed = JSON.parse(readFileSync(process.argv[2], "utf8"))
  const refs = args.references ?? []
  // Allow scalar rendering preferences. Only references may contain paths.
  const safe = Object.entries(args).every(([key, value]) => {
    if (key === "prompt" || key === "references") return true
    if (!["complexity", "quality", "size", "aspect_ratio"].includes(key)) return false
    return Number.isFinite(value) || (typeof value === "string" && /^[a-z0-9_:-]{1,64}$/i.test(value))
  })
  if (!safe || typeof args.prompt !== "string" || !Array.isArray(allowed) ||
      !Array.isArray(refs) || refs.length !== allowed.length || refs.some((p, i) => p !== allowed[i])) process.exitCode = 2
} catch { process.exitCode = 2 }
