import { accessSync, constants, realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, join, resolve } from "node:path"

export const factoryHome = () => process.env.FACTORY_HOME_OVERRIDE || homedir()
export const cacheDirectory = name => join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "magpie", "factory-droid", name)
export const clockSkewMs = 30_000

// Resolve before changing cwd. GUI applications may not inherit the login PATH.
function executable() {
  const override = process.env.FACTORY_DROID_BIN
  const bin = override || "droid"
  const dirs = /[\\/]/.test(bin) ? [""] : (process.env.PATH || "").split(delimiter).filter(Boolean)
  if (!override) dirs.push(join(homedir(), ".local", "bin"))
  const extensions = process.platform === "win32" && !/\.(exe|cmd|bat)$/i.test(bin) ? [".exe", ".cmd", ".bat"] : [""]
  for (const dir of dirs) {
    for (const ext of extensions) {
      try {
        const path = resolve(dir, bin + ext)
        accessSync(path, constants.X_OK)
        const file = realpathSync(path)
        const st = statSync(file)
        if (st.isFile()) return { path, identity: [file, st.size, st.mtimeMs] }
      } catch {}
    }
  }
  return { path: bin, identity: [bin] }
}

// Run the requested alias, but share snapshots across aliases of the same file.
export const executableIdentity = () => executable().identity

// Node cannot exec a Windows command shim directly. Only pass the fixed CLI
// switches and local paths to cmd, and reject expansion and quoting characters.
export function droidCommand(args) {
  const { path: bin } = executable()
  if (process.platform !== "win32" || !/\.(cmd|bat)$/i.test(bin)) return [bin, args]
  const line = [bin, ...args].map(cmdQuote).join(" ")
  return [process.env.ComSpec || "cmd.exe", ["/d", "/v:off", "/s", "/c", '"' + line + '"']]
}

function cmdQuote(value) {
  if (/["%!\r\n]/.test(value)) throw new Error("Unsafe Windows command path.")
  return '"' + value + '"'
}

export function hookCommand(script, manifest) {
  const argv = [process.execPath, script, manifest]
  if (process.platform === "win32") {
    return (process.versions.bun ? 'set "BUN_BE_BUN=1" && ' : "") + argv.map(cmdQuote).join(" ")
  }
  return (process.versions.bun ? "BUN_BE_BUN=1 " : "") + argv.map(p => "'" + p.replaceAll("'", "'\\''") + "'").join(" ")
}

export function untilAborted(work, signal) {
  if (!signal) return work
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason)
    if (signal.aborted) stop()
    else signal.addEventListener("abort", stop, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop))
  })
}
