import { lstat, open, realpath, writeFile } from "node:fs/promises"
import { constants } from "node:fs"
import { factoryHome } from "./platform.mjs"
import { dirname, join } from "node:path"
import { failure } from "./acp.mjs"
import { baseURL } from "./catalog.mjs"
import { invokeBuiltin } from "./native-tools.mjs"

export const imageId = "droid-image"
const imageSDK = "@ai-sdk/openai-compatible"
const name = "Factory Droid Image"
export const imageModel = { name, api: { id: imageId, url: baseURL, npm: imageSDK },
  capabilities: { input: { text: true, image: true }, output: { text: false, image: true }, attachment: true, toolcall: false } }

const maxRef = 5 * 1024 * 1024
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
function format(buffer) {
  if (buffer.subarray(0, 8).equals(png)) return "png"
  if (buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255) return "jpg"
  if (buffer.toString("latin1", 0, 4) === "RIFF" && buffer.toString("latin1", 8, 12) === "WEBP") return "webp"
}

async function reference(value) {
  let bytes
  if (value instanceof Blob && value.size <= maxRef) bytes = Buffer.from(await value.arrayBuffer())
  if (typeof value === "string" && value.length <= Math.ceil(maxRef / 3) * 4 + 40) {
    const match = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(value)
    if (match) {
      const decoded = Buffer.from(match[2], "base64")
      const expected = match[1].toLowerCase() === "png" ? "png" : "jpg"
      const canonical = decoded.toString("base64")
      if ((canonical === match[2] || canonical.replace(/=+$/, "") === match[2]) && format(decoded) === expected) bytes = decoded
    }
  }
  const ext = bytes && format(bytes)
  if (!["png", "jpg"].includes(ext) || bytes.length > maxRef) throw failure(400, "Each reference must be a PNG or JPEG upload of at most 5 MB.")
  return { ext, bytes }
}

async function drawing(key, signal, prompt, refs) {
  const start = Date.now()
  const update = await invokeBuiltin({ name: "GenerateImage", key, signal,
    prompt: "Call GenerateImage once to produce a raster image for this request: " + JSON.stringify(prompt),
    async setup(cwd) {
      const dir = await realpath(cwd)
      const paths = await Promise.all(refs.map(async ({ ext, bytes }, i) => {
        const path = join(dir, "reference-" + (i + 1) + "." + ext)
        await writeFile(path, bytes, { flag: "wx", mode: 0o600 })
        return path
      }))
      await writeFile(join(dir, "references.json"), JSON.stringify(paths), { mode: 0o600 })
      if (!paths.length) return [{ type: "text", text: "\nOmit the references parameter." }]
      return [{ type: "text", text: "\nPass exactly these absolute paths in references, in this order: " + JSON.stringify(paths) }]
    } })
  const saved = [...(update.rawOutput?.text ?? "").matchAll(/^Saved to:[ \t]+(.+)$/gm)].at(-1)?.[1]?.trim()
  if (!saved) throw failure(502, "Droid returned no generated image.")
  const dir = await realpath(join(update.home ?? factoryHome(), ".factory", "generated-images"))
  const original = await lstat(saved)
  const resolved = await realpath(saved)
  if (!original.isFile() || dirname(resolved) !== dir) throw failure(502, "Droid returned an unexpected image path.")
  const file = await open(resolved, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const st = await file.stat()
    if (!st.isFile() || st.ino !== original.ino || st.dev !== original.dev ||
        st.size > 32 * 1024 * 1024 || st.mtimeMs < start - 1000) throw failure(502, "Invalid generated image file.")
    const bytes = await file.readFile()
    if (!format(bytes)) throw failure(502, "Droid returned an unsupported image format.")
    return { b64_json: bytes.toString("base64") }
  } finally { await file.close() }
}

export async function imageResponse(req, edit, key, signal) {
  let fields, uploads
  try {
    if (/^multipart\/form-data\b/i.test(req.headers.get("content-type"))) {
      const form = await req.formData()
      fields = Object.fromEntries(form)
      uploads = [...form.getAll("image"), ...form.getAll("image[]")]
    } else {
      fields = await req.json()
      uploads = fields.image ?? fields.images ?? []
      if (!Array.isArray(uploads)) uploads = [uploads]
    }
  } catch { throw failure(400, "Invalid image request.") }
  if (typeof fields?.model !== "string" || fields.model.split("/").at(-1) !== imageId || typeof fields.prompt !== "string" || !fields.prompt.trim()) throw failure(400, "A droid-image model and prompt are required.")
  if (fields.size != null && typeof fields.size !== "string") throw failure(400, "Image size must be a string.")
  if (fields.mask != null || (fields.response_format && fields.response_format !== "b64_json")) throw failure(400, "Droid supports unmasked images returned as b64_json.")
  if (uploads.length > 4 || (edit ? !uploads.length : uploads.length)) throw failure(400, "Supply 1 to 4 reference images on the edits endpoint.")
  const n = Number(fields.n ?? 1)
  if (!Number.isInteger(n) || n < 1 || n > 4) throw failure(400, "n must be between 1 and 4.")
  const refs = await Promise.all(uploads.map(reference))
  const prompt = fields.size && fields.size !== "auto" ? fields.prompt + "\nRequested dimensions: " + fields.size : fields.prompt
  // Each drawing starts a CLI. Limit one request to two concurrent processes.
  const stop = new AbortController()
  const combined = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal
  const data = new Array(n)
  let next = 0
  async function worker() {
    while (next < n && !combined.aborted) {
      const i = next++
      data[i] = await drawing(key, combined, prompt, refs)
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.min(n, 2) }, worker))
    combined.throwIfAborted()
  } catch (error) {
    stop.abort()
    signal?.throwIfAborted()
    // File system errors from staging references or reading the generated
    // image include absolute local paths. Only forward mapped provider errors.
    if (!error?.status) throw failure(502, "Droid could not access an image file.")
    throw error
  }
  return Response.json({ created: Math.floor(Date.now() / 1000), data })
}
