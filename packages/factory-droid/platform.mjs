import { createHash } from "node:crypto"
import { accessSync, constants, mkdirSync, realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, join, posix, resolve, win32 } from "node:path"

export const factoryHome = () => process.env.FACTORY_HOME_OVERRIDE || homedir()
export const cacheDirectory = name => join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "magpie", "factory-droid", name)
export const clockSkewMs = 30_000

export function processAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (error) { return error.code !== "ESRCH" }
}

// Preserve user tool-manager roots when Droid runs under an isolated HOME so
// version-manager shims (mise, asdf, volta, pyenv, etc.) still resolve binaries.
export function toolHomes(parent = process.env, platform = process.platform) {
  const win = platform === "win32"
  const p = win ? win32 : posix
  const named = name => {
    const key = Object.keys(parent).find(k => (win ? k.toUpperCase() === name : k === name))
    return key != null && typeof parent[key] === "string" ? parent[key] : ""
  }
  const home = named(win ? "USERPROFILE" : "HOME") || homedir()
  const xdg = (name, ...dflt) => named(name) || p.join(home, ...dflt)
  const out = {
    MISE_CONFIG_DIR: p.join(xdg("XDG_CONFIG_HOME", ".config"), "mise"),
    MISE_STATE_DIR: p.join(xdg("XDG_STATE_HOME", ".local", "state"), "mise"),
    RUSTUP_HOME: p.join(home, ".rustup"),
    CARGO_HOME: p.join(home, ".cargo"),
  }
  if (!win) Object.assign(out, {
    MISE_DATA_DIR: p.join(xdg("XDG_DATA_HOME", ".local", "share"), "mise"),
    MISE_CACHE_DIR: p.join(platform === "darwin" ? xdg("XDG_CACHE_HOME", "Library", "Caches") : xdg("XDG_CACHE_HOME", ".cache"), "mise"),
    MISE_TILDE_HOME: home,
    ASDF_DATA_DIR: p.join(home, ".asdf"),
    ASDF_CONFIG_FILE: p.join(home, ".asdfrc"),
    VOLTA_HOME: p.join(home, ".volta"),
    PYENV_ROOT: p.join(home, ".pyenv"),
    RBENV_ROOT: p.join(home, ".rbenv"),
    NODENV_ROOT: p.join(home, ".nodenv"),
  })
  for (const name of Object.keys(out)) if (named(name)) delete out[name]
  return out
}

// API-key runs do not need the user's personal ~/.factory or ~/.agents skills.
// Give each API key an isolated home unless the caller overrode FACTORY_HOME_OVERRIDE
// or opted out via FACTORY_DROID_ISOLATE_HOME=0.
export function runtimeHome(key, env = process.env) {
  if (env.FACTORY_HOME_OVERRIDE) return env.FACTORY_HOME_OVERRIDE
  const apiKey = key || env.FACTORY_API_KEY
  if (!apiKey || /^(?:0|false|off|no)$/i.test(env.FACTORY_DROID_ISOLATE_HOME || "")) return homedir()
  const id = createHash("sha256").update(apiKey).digest("hex").slice(0, 16)
  const dir = join(cacheDirectory("homes"), id)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return dir
}

export function childEnv(key, home, parent = process.env, platform = process.platform) {
  const win = platform === "win32"
  const env = {}
  const names = new Map()
  const assign = source => {
    for (const [k, value] of Object.entries(source || {})) {
      if (value === undefined) continue
      const norm = win ? k.toUpperCase() : k
      if (names.has(norm)) delete env[names.get(norm)]
      names.set(norm, k)
      env[k] = value
    }
  }
  const filtered = Object.fromEntries(Object.entries(parent || {}).filter(([k]) =>
    !/^MAGPIE_/i.test(k) && !/^FACTORY_REQUIRE_FOLDER_TRUST$/i.test(k)))
  assign(filtered)
  const isolate = home && !parent.FACTORY_HOME_OVERRIDE && home !== homedir()
  if (isolate) {
    assign(toolHomes(parent, platform))
    assign({ HOME: home, FACTORY_HOME_OVERRIDE: home, ...(win ? { USERPROFILE: home } : {}) })
  }
  if (key) assign({ FACTORY_API_KEY: key })
  return env
}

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
