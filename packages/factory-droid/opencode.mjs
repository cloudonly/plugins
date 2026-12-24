import { baseURL, createCatalog, npm } from "./catalog.mjs"
import { connect, failure } from "./acp.mjs"
import { prepare, estimateTokens, errorBody } from "./messages.mjs"
import { imageId, imageModel, imageResponse } from "./images.mjs"
import { webSearch } from "./native-tools.mjs"
import { accountQuota } from "./quota.mjs"
import { runMessages } from "./turns.mjs"

const id = "factory-droid"
const local = "factory-droid-local-login"
const name = "Factory Droid (local CLI)"

async function apiKey(auth) {
  const saved = typeof auth === "function" ? await auth() : auth
  return saved?.type === "api" && saved.key !== local ? saved.key : undefined
}

async function serve(request, init, key) {
  const signal = init?.signal ?? request?.signal
  try {
    const url = new URL(request instanceof Request ? request.url : request)
    const path = url.pathname.replace(/\/$/, "")
    if (/\/images\/(generations|edits)$/.test(path)) {
      const req = request instanceof Request && !init ? request : new Request(request, { method: "POST", ...init })
      return await imageResponse(req, path.endsWith("/edits"), key, signal)
    }
    const count = path.endsWith("/messages/count_tokens")
    if (!count && !path.endsWith("/messages")) throw failure(404, "Unknown Messages endpoint.")
    let body
    try {
      body = init?.body != null ? await new Response(init.body).json() : await request.json()
    } catch { throw failure(400, "Expected a JSON Messages request.") }
    const prepared = prepare(body)
    if (count) return Response.json({ input_tokens: estimateTokens(prepared) })
    const headers = new Headers(init?.headers ?? request?.headers)
    return await runMessages({ key, headers, body, prepared, signal })
  } catch (error) {
    signal?.throwIfAborted()
    const status = error.status || 502
    const headers = {}
    if (status === 401 && key) headers["X-Magpie-Sign-In"] = "expired"
    if (status === 429 && error.retryAfter) headers["Retry-After"] = String(error.retryAfter)
    return Response.json(errorBody(error), { status, headers })
  }
}

async function server(input) {
  const catalog = createCatalog()
  function standardOnly(auth, ctx) {
    try {
      if (input?.magpie?.option?.(id, "standard_only") === true) return true
    } catch {}
    return Boolean(
      ctx?.options?.standard_only ?? auth?.metadata?.standard_only ??
      /^(?:1|true|on|yes)$/i.test(process.env.FACTORY_DROID_STANDARD_ONLY || ""))
  }
  return {
    config: async (config) => {
      config.provider ??= {}
      const prev = config.provider[id]
      config.provider[id] = { npm, name, ...prev, models: { default: { name: "Droid default" }, ...prev?.models } }
    },
    search: { droid: { name: "Factory Droid", auth: id, execute: async (input, ctx) => webSearch(input, await apiKey(ctx?.getAuth), ctx?.abort) } },
    auth: {
      provider: id,
      methods: [
        { type: "oauth", label: "Use local Droid login", authorize: async () => ({
          url: "", method: "auto", instructions: "Sign in with droid on the machine running this provider.",
          callback: async () => {
            let rpc
            try {
              rpc = connect({})
              await rpc.initialize()
              await rpc.newSession()
              return { type: "success", key: local }
            }
            catch (error) { return { type: "failed", error: error.message } }
            finally { rpc?.close() }
          },
        }) },
        { type: "api", label: "Factory API key" },
      ],
      options: [
        {
          key: "standard_only",
          label: "Standard usage only",
          description: "Keeps an account in routing only while its Standard usage lasts: once any Standard window (5 hours, 7 days, 30 days) is used up, magpie moves every model, Droid Core's too, to the next account until the window resets. Droid Core and Extra usage are shown but never keep an account in routing.",
        },
      ],
      usage: async (getAuth, ctx) => {
        const auth = typeof getAuth === "function" ? await getAuth() : getAuth
        return accountQuota(await apiKey(auth) || process.env.FACTORY_API_KEY, auth?.metadata?.region, { standardOnly: standardOnly(auth, ctx) })
      },
      loader: async (getAuth) => ({ baseURL, apiKey: local,
        fetch: async (request, init) => serve(request, init, await apiKey(getAuth)) }),
    },
    provider: { id, npm, warming: catalog.warming, models: async (_provider, ctx) => {
      const models = await catalog.models(await apiKey(ctx?.auth), ctx?.signal, ctx?.waitForCatalog)
      if (models[imageId]) models[imageId] = structuredClone(imageModel)
      return models
    } },
  }
}

export default { id, server }
