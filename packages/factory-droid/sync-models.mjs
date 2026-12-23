// Run with bun packages/factory-droid/sync-models.mjs after Factory catalog changes.
// Published plugins are independent, so only the generated data ships.
import { writeFileSync } from "node:fs"
import { _internal } from "../factory/index.mjs"

export const models = _internal.MODELS.map(({ id, context, output }) =>
  [id, _internal.CORE.includes(id) ? "core" : "standard", context, output])

if (import.meta.main) {
  const rows = models.map(row => "  " + JSON.stringify(row)).join(",\n")
  writeFileSync(new URL("./model-data.json", import.meta.url), "[\n" + rows + "\n]\n")
}
