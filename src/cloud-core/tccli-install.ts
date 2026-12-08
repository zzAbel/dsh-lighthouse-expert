/**
 * Managed TCCLI runtime: installs the locked TCCLI release into a plugin-private venv.
 * Never touches PATH or an existing CLI. Activation is an atomic pointer file (`active`).
 *
 * Python fallback chain (first that works wins):
 *   1. host Python 3.10–3.12 with the venv module (PATH, common dirs, or an explicit path)
 *   2. plugin-private python-build-standalone from the fastest reachable source
 * Every venv is created `--without-pip` and gets the same hash-pinned pip wheel: host ensurepip is often
 * missing (Debian/Ubuntu) or bundles an old pip that cannot verify TLS on standalone builds.
 * Package downloads use the fastest reachable index; every file stays `--require-hashes` locked.
 * Timeouts are stall-based (curl speed limit, pip socket timeout) plus a generous overall ceiling.
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, delimiter, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { download, hostOf, PACKAGE_INDEXES, rankSources, sha256, type Exec, type ExecResult } from './tccli-net.js'
import { installPrivatePython, pythonBuildKey } from './tccli-python.js'

/** Overall safety ceiling; real progress is policed by stall detection. */
export const installTimeout = 30 * 60_000

/** pip used to bootstrap venvs created with `--without-pip` (path is identical on PyPI and its mirrors). */
export const PIP_WHEEL = {
  path: 'packages/07/25/ee8c38ae72d66b844ce8eb9711ba905dba21ca1a8a0c960057c41cd23337/pip-26.3-py3-none-any.whl',
  sha256: 'f3b60b20ffaadd4415ed7957212a38ac63fa4c5fa375bd0f4a797777940fad13',
}

export type InstallStep = 'probe' | 'python' | 'pip' | 'packages' | 'verify'
export interface InstallProgress { step: InstallStep; source?: string; bytes?: number }
export type InstallStrategy = 'auto' | 'system-only' | 'private-only'

/** Why a host Python candidate was (not) usable. */
export interface PythonCandidate {
  command: string
  path?: string
  version?: string
  status: 'usable' | 'not-found' | 'unsupported-version' | 'no-venv' | 'probe-failed'
}

export interface InstallOptions {
  strategy?: InstallStrategy
  /** Explicit host interpreter, tried before auto-discovery. */
  pythonPath?: string
  onProgress?: (progress: InstallProgress) => void
}

const code = (name: string, extra: Record<string, unknown> = {}) => Object.assign(new Error(name), { code: name, ...extra })
const PYTHON_NAMES = ['python3.12', 'python3.11', 'python3.10', 'python3']
const PYTHON_DIRS = ['/usr/bin', '/usr/local/bin', '/opt/homebrew/bin']
const PROBE = 'import sys, os, json\nr = {"v": list(sys.version_info[:3]), "exe": os.path.realpath(sys.executable)}\ntry:\n    import venv; r["venv"] = True\nexcept Exception:\n    r["venv"] = False\nprint(json.dumps(r))'

/** Package index → base URL of its `/packages/...` file tree. */
export const packageBase = (index: string) => index === 'https://pypi.org/simple' ? 'https://files.pythonhosted.org' : index.replace(/\/simple\/?$/, '')

export function managedTccli(home: string, env: NodeJS.ProcessEnv, sources: {
  indexes?: string[]
  pythonSources?: string[]
  pythonDirs?: string[]
  pipWheel?: { path: string; sha256: string }
} = {}) {
  const root = join(home, 'runtime-3.1.208.1')
  const marker = join(root, 'active')
  const cache = join(root, 'cache')
  const executable = (dir: string) => join(dir, 'bin', 'tccli')
  const indexes = sources.indexes ?? PACKAGE_INDEXES
  const pythonDirs = sources.pythonDirs ?? PYTHON_DIRS
  const pinnedPip = sources.pipWheel ?? PIP_WHEEL
  const pipEnv: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(env).filter(([key]) => !/^(?:PIP_|PYTHON|VIRTUAL_ENV$|__PYVENV_LAUNCHER__$)/i.test(key)))
  pipEnv.PIP_CONFIG_FILE = '/dev/null'

  const exec: Exec = (file, args, cwd, signal, capture = false): Promise<ExecResult> => {
    signal.throwIfAborted()
    return new Promise(resolve => {
      // Use a dedicated process group so cancellation also stops pip/build children.
      const child = spawn(file, args, { cwd, env: pipEnv, shell: false, detached: true, stdio: ['ignore', capture ? 'pipe' : 'ignore', 'ignore'] })
      let stdout = ''
      child.stdout?.on('data', chunk => { if (stdout.length < 65_536) stdout += chunk })
      const stop = () => {
        if (child.pid) {
          try { process.kill(-child.pid, 'SIGKILL') } catch { child.kill('SIGKILL') }
        }
      }
      child.once('error', e => { signal.removeEventListener('abort', stop); resolve({ ok: false, exit: null, stdout, missing: (e as NodeJS.ErrnoException).code === 'ENOENT' }) })
      child.once('close', exit => { signal.removeEventListener('abort', stop); resolve({ ok: exit === 0 && !signal.aborted, exit, stdout, missing: false }) })
      signal.addEventListener('abort', stop, { once: true })
      if (signal.aborted) stop()
    })
  }

  async function locate(): Promise<string | undefined> {
    try {
      if (!(await lstat(marker)).isFile()) return undefined
      const entry = (await readFile(marker, 'utf8')).trim()
      if (!/^venv-[A-Za-z0-9]{6}$/.test(entry)) return undefined
      const path = executable(join(root, entry))
      return (await lstat(path)).isFile() ? path : undefined
    } catch {
      return undefined
    }
  }

  /** Resolve a bare command through PATH, or an absolute path, to its real executable path. */
  async function resolveCommand(command: string): Promise<string | undefined> {
    const dirs = isAbsolute(command) ? [''] : String(pipEnv.PATH ?? '').split(delimiter).filter(Boolean)
    for (const dir of dirs) {
      const path = dir ? join(dir, command) : command
      try {
        await access(path, constants.X_OK)
        return await realpath(path)
      } catch { /* try next */ }
    }
    return undefined
  }

  /** Probe host interpreters on PATH, common install dirs and an optional explicit path; deduplicated by real path before probing. */
  async function probeHost(signal: AbortSignal, pythonPath?: string): Promise<PythonCandidate[]> {
    const names = [...(pythonPath ? [pythonPath] : []), ...PYTHON_NAMES, ...pythonDirs.flatMap(dir => PYTHON_NAMES.map(name => join(dir, name)))]
    const resolved = new Map<string, string>()
    const result: PythonCandidate[] = []
    for (const name of names) {
      const path = await resolveCommand(name)
      if (!path) { if (name === pythonPath) result.push({ command: name, status: 'not-found' }); continue }
      if (![...resolved.values()].includes(path)) resolved.set(name, path)
    }
    const seen = new Set<string>()
    for (const [command, path] of resolved) {
      const probe = await exec(path, ['-I', '-c', PROBE], home, AbortSignal.any([signal, AbortSignal.timeout(5000)]), true)
      signal.throwIfAborted()
      if (probe.missing) continue
      let info: { v?: number[]; exe?: string; venv?: boolean } | undefined
      try { info = probe.ok ? JSON.parse(probe.stdout) : undefined } catch { info = undefined }
      if (!info?.exe || !Array.isArray(info.v)) { result.push({ command, path, status: 'probe-failed' }); continue }
      if (seen.has(info.exe)) continue
      seen.add(info.exe)
      const [major, minor] = info.v
      const version = info.v.join('.')
      const status: PythonCandidate['status'] = major !== 3 || minor < 10 || minor > 12 ? 'unsupported-version' : info.venv ? 'usable' : 'no-venv'
      result.push({ command, path: info.exe, version, status })
    }
    return result
  }

  /** Read-only environment report (used for diagnostics; no download, no file writes besides the home dir). */
  async function diagnose(signal: AbortSignal, pythonPath?: string) {
    await mkdir(home, { recursive: true, mode: 0o700 })
    const [candidates, reachable] = await Promise.all([
      probeHost(signal, pythonPath),
      rankSources(exec, indexes.map(i => `${i}/tccli/`), home, signal).catch(() => [] as number[]),
    ])
    return { platform: process.platform, arch: process.arch, pythonBuild: pythonBuildKey(), candidates, indexes: reachable.map(i => hostOf(indexes[i])), installed: Boolean(await locate()) }
  }

  async function install(signal: AbortSignal, verify: (path: string, signal: AbortSignal) => Promise<boolean>, options: InstallOptions = {}): Promise<string> {
    if (process.platform !== 'linux' && process.platform !== 'darwin') throw code('TCCLI_INSTALL_PLATFORM')
    const { strategy = 'auto', pythonPath, onProgress } = options
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(installTimeout)])
    await mkdir(cache, { recursive: true, mode: 0o700 })
    const tmp = await mkdtemp(join(root, 'tmp-'))
    // Builds (crcmod) and pip need a writable temp/cache even when the host TMPDIR is not.
    Object.assign(pipEnv, { TMPDIR: tmp, TMP: tmp, TEMP: tmp })
    let dir: string | undefined
    let privatePython: string | undefined
    let candidates: PythonCandidate[] = []
    const next = join(root, `active-${randomUUID()}`)
    let activated = false

    const run = async (file: string, args: string[], stepSignal: AbortSignal = deadline) => (await exec(file, args, root, stepSignal)).ok
    const fail = (name: string, extra: Record<string, unknown> = {}) => code(name, { hostPython: candidates, ...extra })

    let ranked: string[] | undefined
    async function indexOrder(): Promise<string[]> {
      if (ranked) return ranked
      const order = await rankSources(exec, indexes.map(i => `${i}/tccli/`), root, deadline)
      if (!order.length) throw fail('TCCLI_INSTALL_INDEX_UNREACHABLE', { detail: indexes.map(hostOf) })
      return ranked = order.map(i => indexes[i])
    }

    /** Fetch the pinned pip wheel once (cached by hash), trying indexes in measured order. */
    async function pipWheel(): Promise<string> {
      const wheel = join(cache, basename(pinnedPip.path))
      try { if (await sha256(wheel, deadline) === pinnedPip.sha256) return wheel } catch { /* not cached yet */ }
      const partial = join(tmp, 'pip.whl')
      const tried: string[] = []
      for (const index of await indexOrder()) {
        const url = `${packageBase(index)}/${pinnedPip.path}`
        onProgress?.({ step: 'pip', source: hostOf(url) })
        tried.push(hostOf(url))
        try { await download(exec, url, partial, root, deadline) } catch (e) {
          deadline.throwIfAborted()
          if ((e as { code?: string }).code === 'TCCLI_INSTALL_CURL_MISSING') throw e
          continue
        }
        if (await sha256(partial, deadline) === pinnedPip.sha256) { await rename(partial, wheel); return wheel }
      }
      throw fail('TCCLI_INSTALL_PIP_BOOTSTRAP', { detail: tried })
    }

    /** venv without ensurepip + the pinned pip, so every interpreter ends up with the same verified pip. */
    async function createVenv(python: string): Promise<string | undefined> {
      const venv = dir = await mkdtemp(join(root, 'venv-'))
      const py = join(venv, 'bin', 'python')
      let ok = await run(python, ['-I', '-m', 'venv', '--without-pip', venv])
      if (ok) {
        const wheel = await pipWheel()
        // Documented way to run pip straight from its wheel; the wheel itself is hash-verified above.
        ok = await run(py, ['-I', join(wheel, 'pip'), 'install', '--isolated', '--no-index', '--no-deps', '--no-cache-dir', '--disable-pip-version-check', '--no-input', wheel])
      }
      if (ok && await run(py, ['-I', '-m', 'pip', '--version'])) return venv
      await discard()
      return undefined
    }
    async function discard() {
      if (dir) await rm(dir, { recursive: true, force: true })
      dir = undefined
    }

    const pip = ['-I', '-m', 'pip', '--isolated', '--disable-pip-version-check', '--no-input']
    const lock = (name: string) => fileURLToPath(new URL(`../../generated/${name}`, import.meta.url))
    const tried = new Set<string>()
    /** Install the locked packages, trying indexes in measured order. */
    async function installPackages(py: string): Promise<boolean> {
      for (const index of await indexOrder()) {
        onProgress?.({ step: 'packages', source: hostOf(index) })
        tried.add(hostOf(index))
        const options = ['install', '--require-hashes', '--no-deps', '--cache-dir', join(cache, 'pip'), '--index-url', index, '--timeout', '20', '--retries', '2']
        if (await run(py, [...pip, ...options, '--only-binary=:all:', '-r', lock('tccli-build-requirements.txt')]) &&
          await run(py, [...pip, ...options, '--no-build-isolation', '--only-binary=:all:', '--no-binary=crcmod', '-r', lock('tccli-requirements.txt')])) return true
        deadline.throwIfAborted()
      }
      return false
    }

    try {
      // 1) Host Python.
      let venv: string | undefined
      let hostVenvFailed = false
      if (strategy !== 'private-only') {
        onProgress?.({ step: 'probe' })
        candidates = await probeHost(deadline, pythonPath)
        for (const c of candidates) {
          if (c.status === 'usable' && (venv = await createVenv(c.path as string))) break
        }
        // Indexes were reachable via curl, so a host venv that still cannot install usually has a broken
        // TLS/SSL setup; drop it and retry once with the plugin-private Python.
        if (venv && !await installPackages(join(venv, 'bin', 'python'))) {
          hostVenvFailed = true
          venv = undefined
          await discard()
        }
        if (!venv && strategy === 'system-only') {
          throw fail(hostVenvFailed ? 'TCCLI_INSTALL_PACKAGES' : 'TCCLI_INSTALL_NO_HOST_PYTHON', { detail: [...tried] })
        }
      }
      // 2) Verified plugin-private Python.
      if (!venv) {
        deadline.throwIfAborted()
        onProgress?.({ step: 'python' })
        privatePython = await mkdtemp(join(root, 'python-'))
        const python = await installPrivatePython(privatePython, exec, deadline,
          { cacheDir: cache, sources: sources.pythonSources, onProgress: p => onProgress?.({ step: 'python', ...p }) })
          .catch((e: Error & { code?: string }) => { throw Object.assign(e, { hostPython: candidates }) })
        venv = await createVenv(python)
        if (!venv) throw fail('TCCLI_INSTALL_VENV')
        if (!await installPackages(join(venv, 'bin', 'python'))) throw fail('TCCLI_INSTALL_PACKAGES', { detail: [...tried] })
      }
      const py = join(venv, 'bin', 'python')
      onProgress?.({ step: 'verify' })
      if (!await run(py, [...pip, 'check']) || !await verify(executable(venv), deadline)) {
        deadline.throwIfAborted()
        throw fail('TCCLI_INSTALL_FAILED')
      }
      await writeFile(next, basename(venv), { mode: 0o600, flag: 'wx' })
      deadline.throwIfAborted()
      // Keep the venv at its original path: console scripts can embed absolute paths.
      await rename(next, marker)
      activated = true
      // Downloads are kept across failed attempts so a retry resumes quickly; drop them once active.
      await rm(cache, { recursive: true, force: true })
      return executable(venv)
    } finally {
      await rm(next, { force: true })
      await rm(tmp, { recursive: true, force: true })
      if (!activated) {
        if (dir) await rm(dir, { recursive: true, force: true })
        if (privatePython) await rm(privatePython, { recursive: true, force: true })
      }
    }
  }

  return { locate, install, diagnose }
}
