import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"

const api = "https://api.factory.ai"
const periods = [["fiveHour", "5 hours", 18_000], ["weekly", "7 days", 604_800], ["monthly", "30 days", 2_592_000]]

const models = JSON.parse(readFileSync(new URL("./model-data.json", import.meta.url), "utf8"))
const pools = { core: [], standard: [] }
export const modelLimits = new Map()
for (const [id, pool, context, output] of models) {
  pools[pool].push(id)
  if (context > 0 && output > 0) modelLimits.set(id, { context, output })
}

// Share only the regional lookup, never the balance or the original key.
const regions = new Map()
async function lookupRegion(key, get) {
  const id = createHash("sha256").update(key).digest("hex")
  const cached = regions.get(id)
  if (cached?.expires > Date.now()) return cached.region
  regions.delete(id)
  if (regions.size >= 32) regions.delete(regions.keys().next().value)
  const region = get(api + "/api/cli/whoami").then(data => data.region)
  const entry = { region, expires: Date.now() + 5 * 60_000 }
  regions.set(id, entry)
  try { return await region }
  catch (error) {
    if (regions.get(id) === entry) regions.delete(id)
    throw error
  }
}

// These windows mirror the Factory subscription. Model selection stays in Droid.
export async function accountQuota(key, region, { standardOnly = false } = {}) {
  if (!key) return { error: "An API key is required to read Factory limits. Local Droid logins can use /status.", signIn: "kept" }
  const headers = { Authorization: "Bearer " + key, Accept: "application/json", "X-Factory-Client": "cli" }
  const get = async url => {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(8_000), redirect: "error" })
    if (!r.ok) throw Object.assign(new Error("Factory quota request returned HTTP " + r.status), { status: r.status })
    return r.json()
  }
  try {
    if (region == null) region = await lookupRegion(key, get)
    const base = region === "eu" ? "https://api.eu.factory.ai" : api
    const limits = await get(base + "/api/billing/limits")
    const windows = []
    const extra = limits.extraUsageAllowed === true && limits.extraUsageBalanceCents > 0
    for (const [pool, prefix] of [["standard", ""], ["core", "Droid Core · "]]) {
      const core = pool === "core"
      for (const [field, name, span] of periods) {
        const w = limits.limits?.[pool]?.[field]
        if (!Number.isFinite(w?.usedPercent)) continue
        const win = { name: prefix + name, used: Math.max(0, Math.min(100, w.usedPercent)), span }
        if (standardOnly) {
          if (core) {
            win.aside = true
            win.models = [...pools.core]
          }
        } else {
          if (extra) win.aside = true
          if (core) win.models = [...pools.core]
          else win.notModels = [...pools.core]
        }
        const end = w.windowEnd
        if (end) {
          const date = new Date(/^\d+$/.test(end) ? Number(end) : end)
          if (Number.isFinite(date.getTime())) win.resetsAt = date.toISOString()
        }
        windows.push(win)
      }
    }
    if (Number.isFinite(limits.extraUsageBalanceCents) && limits.extraUsageBalanceCents > 0) {
      windows.push({ name: "Extra usage", used: 0, display: "$" + (limits.extraUsageBalanceCents / 100).toFixed(2), aside: true })
    }
    if (!windows.length) throw new Error("Factory reported no usage limits for this account.")
    return { windows, signIn: "kept" }
  } catch (error) {
    if (error?.status === 401) {
      regions.delete(createHash("sha256").update(key).digest("hex"))
      return { error: error.message, signIn: "expired" }
    }
    return { error: error.message, signIn: "kept" }
  }
}
