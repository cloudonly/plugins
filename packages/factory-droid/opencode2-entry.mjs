import adapter, { setup } from "./opencode2.mjs"
import plugin from "./opencode.mjs"

// The shared OpenCode 2 adapter checks warming() once, after startup.
// It reads the catalog only once per subsequent sign-in or switch, so
// that read must include the outcome of the new account's image probe.
async function server(...args) {
  const hooks = await plugin.server(...args)
  const { models, warming } = hooks.provider
  let startup = true
  hooks.provider.warming = () => {
    startup = false
    return warming()
  }
  hooks.provider.models = (provider, ctx) => models(provider, { ...ctx, waitForCatalog: !startup })
  return hooks
}

export default { id: adapter.id, setup: ctx => setup(ctx, { default: { server } }) }
