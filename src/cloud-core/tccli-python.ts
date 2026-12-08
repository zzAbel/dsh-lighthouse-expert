/**
 * Plugin-private Python fallback: used only when the host has no Python 3.10–3.12 with a usable venv.
 * Downloads an official python-build-standalone build from the fastest reachable source, verifies its
 * pinned SHA256 and unpacks it into the plugin directory.
 */
import { rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { download, hostOf, rankSources, sha256, type Exec } from './tccli-net.js'

export const PYTHON_RELEASE = '20261124'
export const PYTHON_VERSION = '3.12.16'

// Astral python-build-standalone release 20261124, SHA256SUMS.
export const PYTHON_BUILDS: Record<string, [target: string, sha256: string]> = {
  'darwin-arm64': ['aarch64-apple-darwin', '9d6d9d0d85feda3f9cb4eb3e048f0fed21ed280feda087927eaa4fbc7124826f'],
  'darwin-x64': ['x86_64-apple-darwin', '6d7ef4efa1adf65f312e6e865040ce03ef8a4bd7e1b45415193295c9ffc0dbdd'],
  'linux-arm64-gnu': ['aarch64-unknown-linux-gnu', '518e24b37e356775d82d5609cd9d48e27e211381a39ae416381ba696bf76c25c'],
  'linux-x64-gnu': ['x86_64-unknown-linux-gnu', '7e1adaea26c959d13aa1120be1ae62a1ea1bb52adcb382679fffe9217e22adff'],
  'linux-arm64-musl': ['aarch64-unknown-linux-musl', '58c596296e8d5a60474e04ff2d9ae601d706860cde2e5a92f065c57d2ce90b2b'],
  'linux-x64-musl': ['x86_64-unknown-linux-musl', 'da7afb8381ddd5c4356c9c09cd54fe2f79f868c181f04df94264e7965f472db7'],
}

/** Official GitHub release first; npmmirror mirrors the same release files (hash-checked like any source). */
export const PYTHON_SOURCES = [
  'https://github.com/astral-sh/python-build-standalone/releases/download',
  'https://registry.npmmirror.com/-/binary/python-build-standalone',
]

const error = (code: string, detail?: string[]) => Object.assign(new Error(code), { code, detail })

export function pythonBuildKey(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string {
  const report = platform === 'linux' ? (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined) : undefined
  const libc = platform === 'linux' ? (report?.header?.glibcVersionRuntime ? '-gnu' : '-musl') : ''
  return `${platform}-${arch}${libc}`
}

export interface PythonProgress { source?: string; bytes?: number }

/**
 * Install the pinned standalone Python into `dir`.
 * Sources are ranked by a 256 KB probe; a stalled, failed or tampered download falls through to the next source.
 * @returns path of the private python3.12 executable
 */
export async function installPrivatePython(dir: string, exec: Exec, signal: AbortSignal, options: {
  key?: string
  sources?: string[]
  /** Verified archives are kept here (named by hash) so a retry skips the download. */
  cacheDir?: string
  onProgress?: (progress: PythonProgress) => void
} = {}): Promise<string> {
  const { key = pythonBuildKey(), sources = PYTHON_SOURCES, cacheDir = dir, onProgress } = options
  const build = PYTHON_BUILDS[key]
  if (!build) throw error('TCCLI_INSTALL_PYTHON_PLATFORM', [key])
  const [target, expected] = build
  const archive = join(cacheDir, `python-${expected}.tar.gz`)
  const unpack = async () => {
    const unpacked = await exec('tar', ['-xzf', archive, '-C', dir], dir, signal)
    signal.throwIfAborted()
    if (!unpacked.ok) throw error('TCCLI_INSTALL_PYTHON_UNPACK')
    return join(dir, 'python', 'bin', 'python3.12')
  }
  try { if (await sha256(archive, signal) === expected) return await unpack() } catch (e) {
    if ((e as { code?: string }).code === 'TCCLI_INSTALL_PYTHON_UNPACK') throw e
    signal.throwIfAborted()
  }
  const partial = join(dir, 'python.tar.gz.part')
  const name = `cpython-${PYTHON_VERSION}%2B${PYTHON_RELEASE}-${target}-install_only_stripped.tar.gz`
  const urls = sources.map(base => `${base}/${PYTHON_RELEASE}/${name}`)
  const order = await rankSources(exec, urls, dir, signal, 262_144)
  if (!order.length) throw error('TCCLI_INSTALL_PYTHON_DOWNLOAD', sources.map(hostOf))
  const failures: string[] = []
  let tampered = false
  for (const index of order) {
    const url = urls[index]
    onProgress?.({ source: hostOf(url), bytes: 0 })
    try {
      await download(exec, url, partial, dir, signal, bytes => onProgress?.({ source: hostOf(url), bytes }))
    } catch (e) {
      signal.throwIfAborted()
      if ((e as { code?: string }).code === 'TCCLI_INSTALL_CURL_MISSING') throw e
      failures.push(hostOf(url))
      continue
    }
    if (await sha256(partial, signal) === expected) {
      await rename(partial, archive)
      return await unpack()
    }
    // Never unpack an unverified archive; another source may still serve the genuine file.
    tampered = true
    failures.push(hostOf(url))
    await rm(partial, { force: true })
  }
  throw error(tampered ? 'TCCLI_INSTALL_PYTHON_INTEGRITY' : 'TCCLI_INSTALL_PYTHON_DOWNLOAD', failures)
}
