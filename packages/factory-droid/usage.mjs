// Droid 1.21 writes cumulative counts after each model call, including calls
// made before an MCP result. ACP usage_update.used measures context size.
import { readFileSync, realpathSync } from "node:fs"
import { factoryHome } from "./platform.mjs"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

const fields = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheCreationTokens"]
const zero = () => Object.fromEntries(fields.map(key => [key, 0]))
const valid = value => Number.isSafeInteger(value) && value >= 0

export function sessionMeter(cwd, sessionId, previous = {}, home = factoryHome()) {
  const dir = realpathSync(cwd).replace(/[\\/:]/g, "-")
  const file = /^[\w-]+$/.test(sessionId)
    ? join(home, ".factory", "sessions", dir, sessionId + ".settings.json")
    : undefined
  const charged = zero()
  for (const field of fields) if (valid(previous[field])) charged[field] = previous[field]
  let base = zero()
  return {
    begin() { base = { ...charged } },
    snapshot() { return { ...charged } },
    async read(acp, { wait = true } = {}) {
      let totals
      const direct = { ...acp, cacheReadTokens: acp?.cachedReadTokens ?? acp?.cacheReadTokens,
        cacheCreationTokens: acp?.cachedWriteTokens ?? acp?.cacheCreationTokens }
      // Input/output alone leave cache usage unresolved until Droid replaces
      // the settings file. An explicit zero in ACP is a complete counter.
      const complete = fields.every(f => valid(direct[f]))
      for (let attempt = 0; file; attempt++) {
        try { totals = JSON.parse(readFileSync(file, "utf8")).tokenUsage } catch {}
        // A late cache write for the previous turn may advance just one field.
        const advanced = fields.some(f => valid(totals?.[f]) && totals[f] > charged[f])
        const caughtUp = fields.every(f => !valid(direct[f]) || (valid(totals?.[f]) && totals[f] >= base[f] + direct[f]))
        if (!wait || complete || attempt === 6 || (advanced && caughtUp)) break
        await sleep(25)
      }
      const delta = zero()
      for (const field of fields) {
        const total = Math.max(valid(totals?.[field]) ? totals[field] : 0,
          valid(direct[field]) ? base[field] + direct[field] : 0)
        delta[field] = Math.max(0, total - charged[field])
        charged[field] += delta[field]
      }
      return delta
    },
  }
}
