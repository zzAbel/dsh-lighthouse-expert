/**
 * Network helpers for the managed TCCLI install: source ranking and stall-aware downloads through curl.
 * Every artifact fetched here is verified against a pinned SHA256 by the caller, so a mirror can only
 * make the install faster or fail it, never change what gets executed.
 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'

export interface ExecResult { ok: boolean; exit: number | null; stdout: string; missing: boolean }
export type Exec = (file: string, args: string[], cwd: string, signal: AbortSignal, capture?: boolean) => Promise<ExecResult>

/** Official PyPI first; mirrors are tried in measured order and stay hash-locked. */
export const PACKAGE_INDEXES = [
  'https://pypi.org/simple',
  'https://mirrors.cloud.tencent.com/pypi/simple',
  'https://mirrors.aliyun.com/pypi/simple',
  'https://pypi.tuna.tsinghua.edu.cn/simple',
]

const curlBase = ['-q', '--fail', '--silent', '--location', '--proto', '=https', '--proto-redir', '=https', '--max-redirs', '5', '--connect-timeout', '10']
const error = (code: string, detail?: string[]) => Object.assign(new Error(code), { code, detail })

export const hostOf = (url: string) => { try { return new URL(url).host } catch { return url } }

/**
 * Measure each source in parallel and return the reachable ones, fastest first.
 * @param urls - probe URLs (one per source)
 * @param range - bytes to fetch, so the probe reflects throughput rather than only latency
 */
export async function rankSources(exec: Exec, urls: string[], cwd: string, signal: AbortSignal, range?: number): Promise<number[]> {
  const timings = await Promise.all(urls.map(async (url, index) => {
    const started = Date.now()
    const probe = AbortSignal.any([signal, AbortSignal.timeout(10_000)])
    const result = await exec('curl', [...curlBase, '--max-time', '8', ...(range ? ['--range', `0-${range - 1}`] : []), '--output', '/dev/null', url], cwd, probe)
    if (result.missing) throw error('TCCLI_INSTALL_CURL_MISSING')
    return { index, ms: result.ok ? Date.now() - started : Infinity }
  }))
  signal.throwIfAborted()
  return timings.filter(t => t.ms !== Infinity).sort((a, b) => a.ms - b.ms).map(t => t.index)
}

/**
 * Download a file, aborting when throughput stays below 10 KB/s for 30s instead of using a fixed total timeout.
 * @param onBytes - periodic progress callback with the bytes written so far
 * @returns the effective URL after redirects
 */
export async function download(exec: Exec, url: string, file: string, cwd: string, signal: AbortSignal, onBytes?: (bytes: number) => void): Promise<string> {
  const timer = onBytes ? setInterval(() => { stat(file).then(s => onBytes(s.size), () => {}) }, 1000) : undefined
  try {
    const result = await exec('curl', [...curlBase, '--speed-limit', '10240', '--speed-time', '30', '--max-filesize', '100000000',
      '--write-out', '%{url_effective}', '--output', file, url], cwd, signal, true)
    signal.throwIfAborted()
    if (result.missing) throw error('TCCLI_INSTALL_CURL_MISSING')
    if (!result.ok) throw error(result.exit === 28 ? 'TCCLI_INSTALL_DOWNLOAD_STALLED' : 'TCCLI_INSTALL_DOWNLOAD_FAILED', [hostOf(url)])
    return result.stdout.trim() || url
  } finally {
    if (timer) clearInterval(timer)
  }
}

/** SHA256 of a local file, streamed. */
export async function sha256(file: string, signal: AbortSignal): Promise<string> {
  const hash = createHash('sha256')
  for await (const data of createReadStream(file, { signal })) hash.update(data as Buffer)
  return hash.digest('hex')
}
