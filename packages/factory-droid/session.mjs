import { configOption, failure, optionValues } from "./acp.mjs"

export const promptTimeout = 300_000
const effortOrder = ["none", "off", "minimal", "low", "medium", "high", "xhigh", "max"]

function closestEffort(target, offered) {
  const index = effortOrder.indexOf(target)
  if (index < 0 || !offered.length) return target
  let best = offered[0]
  for (const candidate of offered.slice(1)) {
    const ci = effortOrder.indexOf(candidate)
    const bi = effortOrder.indexOf(best)
    if (ci < 0) continue
    if (bi < 0 || Math.abs(ci - index) < Math.abs(bi - index) ||
        (Math.abs(ci - index) === Math.abs(bi - index) && ci > bi)) {
      best = candidate
    }
  }
  return best
}

// Newer agents can publish the updated pickers in session/update instead
// of the set_config_option reply. Keep one view for chat and native tools.
export function sessionSettings() {
  let options, model, effort, tolerated
  function update(event) {
    if (!Array.isArray(event?.configOptions)) return
    options = event.configOptions
    model = configOption(options, "model")?.currentValue ?? model
    effort = configOption(options, "thought_level")?.currentValue
    tolerated = undefined
  }
  return {
    update,
    async open(rpc, session) {
      model = session.models?.currentModelId
      update(session)
      const { sessionId } = session
      if (session.modes?.currentModeId && session.modes.currentModeId !== "normal") {
        update(await rpc.request("session/set_mode", { sessionId, modeId: "normal" }))
      }
      async function select(target) {
        if (target === "default" || target === model) return
        const picker = configOption(options, "model")
        let before = options, changed
        if (optionValues(picker).some(o => o.value === target)) {
          try {
            changed = await rpc.request("session/set_config_option", { sessionId, configId: picker.id, value: target })
          } catch (error) { if (error.rpcCode !== -32601) throw error }
        }
        if (changed === undefined) {
          // Notifications during a failed config call predate the legacy switch.
          before = options
          changed = await rpc.request("session/set_model", { sessionId, modelId: target })
        }
        update(changed)
        const reported = options !== before && configOption(options, "model")?.currentValue
        if (reported && reported !== target) throw failure(502, "Droid did not apply the requested model.")
        if (options === before) effort = undefined
        model = target
        tolerated = undefined
      }
      return {
        async preferLightModel() {
          const picker = configOption(options, "model")
          const ids = picker ? optionValues(picker).map(o => o.value)
            : (session.models?.availableModels ?? []).filter(m => !m.disabled).map(m => m.modelId)
          const light = ["deepseek-v4.1-flash-1214", "deepseek-v4.1-flash-1017", "deepseek-v4.1-flash"].find(id => ids.includes(id))
          if (!light) return
          try { await select(light) }
          catch (error) {
            // Only the lightweight model is optional. Propagate account,
            // capacity and transport failures to the host for routing.
            if (rpc.ended || ![400, 403, 502].includes(error.status)) throw error
          }
        },
        async configure(target, requested, { inferred = false } = {}) {
          await select(target)
          if (requested == null || requested === effort || requested === tolerated) return
          const option = configOption(options, "thought_level")
          // Non-reasoning models do not expose thought_level; tolerate a global client effort.
          if (!option) {
            tolerated = requested
            return
          }
          const values = optionValues(option).map(o => o.value)
          const desired = inferred && values.length && !values.includes(requested) ? closestEffort(requested, values) : requested
          if (desired === effort) {
            tolerated = requested
            return
          }
          const offered = values.includes(desired)
          const before = options
          update(await rpc.request("session/set_config_option", { sessionId, configId: option.id, value: desired }))
          if (options === before) effort = desired
          if (offered && effort != null && effort !== desired) {
            throw failure(502, "Droid did not apply the requested reasoning effort.")
          }
          // Droid accepts some valid but unlisted levels by keeping its own.
          tolerated = offered && desired === requested ? undefined : requested
        },
      }
    },
  }
}
