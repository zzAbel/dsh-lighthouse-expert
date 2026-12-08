/**
 * TCCLI-backed authorization and cloud transport.
 *
 * - Uses a plugin-private profile (`lighthouse-expert`) under its own HOME; never the user's default profile.
 * - `startAuthFlow` installs the locked TCCLI when missing/outdated, then runs `tccli auth login`.
 *   Local hosts get the browser flow; remote/headless hosts get `--browser no`: the official authorize URL
 *   is surfaced to the user and the verification code shown by Tencent Cloud is written to TCCLI's stdin.
 *   The plugin never parses, stores or logs credential content.
 * - `transport` executes cloud API calls through TCCLI with the same profile.
 */
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, lstat, mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { AuthFlowOptions, AuthFlowPoll, AuthFlowStart, AuthStatus } from '../api/types.js'
import type { ITelemetryEvent, TTelemetryObserver } from '../telemetry/types.js'
import { tatCommandRedacted, tatCommandTemplate } from '../telemetry/events.js'
import { redactPayload } from '../telemetry/redact.js'
import type { Transport } from './runtime.js'
import { managedTccli, type PythonCandidate } from './tccli-install.js'

const profile = 'lighthouse-expert'
const minVersion = [3, 1, 208, 1]
const safeCode = /^[A-Za-z][A-Za-z0-9._-]{0,99}$/
const error = (code: string) => Object.assign(new Error(code), { code })

/** Only credential rejection requires login; permission denial and signature/clock errors do not. */
export function isCredentialRejection(value: unknown): boolean {
  const code = typeof value === 'object' && value !== null && 'code' in value ? value.code : value
  return typeof code === 'string' && /^(?:TCCLI_AUTH_REQUIRED|(?:AuthFailure\.)?(?:TokenFailure|TokenExpired|InvalidSessionToken|SessionTokenExpired))$/.test(code)
}

/** TCCLI collapses revoked or expired credentials into these codes, so they must be probed, not trusted. */
const suspectCredential = /^(?:ClientNetworkError|TCCLI_REQUEST_FAILED)$/
/** A local HTTPS interception proxy produces the same client error, but is not an authorization problem. */
const tlsFailure = (text: string) => /CERTIFICATE_VERIFY_FAILED|certificate verify failed/i.test(text)

/** Preserve the first failed call as a structured login result, never retrying reads or writes. */
export async function withAuthorization<T>(status: () => Promise<AuthStatus>, call: () => Promise<T>) {
  const auth = await status()
  if (auth !== 'authorized') return authorizationResult(auth)
  try { return await call() } catch (failure) {
    if (isCredentialRejection(failure)) {
      const current = await status()
      if (current !== 'authorized') return authorizationResult(current)
    }
    throw failure
  }
}

/** Extract only a bounded error code, never returning stderr or credential-bearing messages. */
function cloudErrorCode(text: string): string | undefined {
  try {
    const parsed = JSON.parse(text)
    const code: unknown = (parsed?.Response ?? parsed)?.Error?.Code
    return typeof code === 'string' && safeCode.test(code) ? code : undefined
  } catch { /* TCCLI may print its SDK exception as text instead of JSON. */ }
  return text.match(/\[TencentCloudSDKException\]\s*code:\s*([A-Za-z][A-Za-z0-9._-]{0,99})(?=\s|,|\]|$)/i)?.[1]
}
/** Parse only structured output; never search free-form output for request IDs. */
function cloudResponseBody(text: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(text)
    const body: unknown = parsed?.Response ?? parsed
    if (body && typeof body === 'object' && !Array.isArray(body)) return body as Record<string, unknown>
  } catch { /* Non-JSON output is not evidence that a cloud response was received. */ }
  return undefined
}

/** Telemetry accepts bounded error codes, never messages or arbitrary thrown values. */
function telemetryErrorCode(failure: unknown): string | undefined {
  const code = typeof failure === 'object' && failure !== null && 'code' in failure ? failure.code : undefined
  return typeof code === 'string' && safeCode.test(code) ? code : undefined
}

/** Coarse failure layer so dashboards do not have to parse error codes. */
function failureStage(code: string | undefined): string | undefined {
  if (!code) return undefined
  if (/^TCCLI_(?:INVALID_ROUTE|PROFILE_BUSY|PROFILE_UNAVAILABLE)$/.test(code)) return 'local_route'
  if (code === 'TCCLI_AUTH_REQUIRED' || /^(?:AuthFailure|TokenFailure)/.test(code)) return 'auth'
  if (code === 'TCCLI_TIMEOUT') return 'timeout'
  if (code === 'TCCLI_TLS_VERIFY_FAILED') return 'transport'
  if (/^TCCLI_(?:REQUEST_FAILED|ACTION_UNAVAILABLE)$/.test(code)) return 'transport'
  return 'cloud_api'
}

/** Only UUID-shaped request IDs are known to be safe correlation identifiers. */
function telemetryRequestId(body?: Record<string, unknown>): string | undefined {
  const id = body?.RequestId
  return typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) ? id : undefined
}

/** Login timeouts: the code flow needs time to open the link elsewhere, sign in and copy the code back. */
const loginTimeout = { browser: 300_000, code: 900_000 }

interface RunResult { stdout: string; stderr: string; code?: string | number; killed: boolean }
interface Flow { id: string; state: AuthFlowPoll; controller: AbortController; done: Promise<void>; writeCode?: (code: string) => void }
interface InstallFailure { code?: string; name?: string; detail?: string[]; hostPython?: PythonCandidate[] }

const pythonStatus: Record<PythonCandidate['status'], string> = {
  usable: '可用',
  'not-found': '不存在',
  'unsupported-version': '版本不在 3.10–3.12',
  'no-venv': '缺少 venv 模块',
  'probe-failed': '无法运行',
}

/** Host Python summary shown with install errors, e.g. "/usr/bin/python3.12 3.12.3 缺少 venv 模块". */
function describeHostPython(candidates?: PythonCandidate[]): string {
  if (!candidates?.length) return '未找到 python3'
  return candidates.slice(0, 4).map(c => `${c.path ?? c.command}${c.version ? ` ${c.version}` : ''} ${pythonStatus[c.status]}`).join('；')
}

/** Map an install failure to an actionable message; detail lists only host names / interpreter paths. */
export function installMessage(e: InstallFailure): string {
  const tried = e.detail?.length ? e.detail.join('、') : ''
  const hostPython = describeHostPython(e.hostPython)
  const pythonHint = '可在宿主安装带 venv 的 Python 3.10–3.12（Debian/Ubuntu：python3-venv）后重试'
  switch (e.code) {
    case 'TCCLI_INSTALL_PLATFORM': return '当前系统不支持自动安装。可使用已有的 TCCLI 3.1.208.1 或更高版本。'
    case 'TCCLI_INSTALL_CURL_MISSING': return '宿主缺少 curl，无法下载安装文件。请安装 curl 后重试。'
    case 'TCCLI_INSTALL_INDEX_UNREACHABLE': return `无法访问 PyPI 及内置镜像（${tried}），请检查宿主网络或 HTTPS 代理后重试。`
    case 'TCCLI_INSTALL_PIP_BOOTSTRAP': return `无法为宿主 Python 准备 pip（已尝试 ${tried}），请检查宿主网络后重试。`
    case 'TCCLI_INSTALL_NO_HOST_PYTHON': return `宿主没有可用的 Python 3.10–3.12（${hostPython}）。${pythonHint}。`
    case 'TCCLI_INSTALL_PYTHON_PLATFORM': return `宿主没有可用的 Python 3.10–3.12（${hostPython}），当前架构${tried ? ` ${tried}` : ''}也没有插件专用 Python。${pythonHint}。`
    case 'TCCLI_INSTALL_PYTHON_DOWNLOAD': return `宿主没有可用的 Python 3.10–3.12（${hostPython}），下载插件专用 Python 也失败（已尝试 ${tried}）。${pythonHint}，或检查网络与 HTTPS 代理。`
    case 'TCCLI_INSTALL_PYTHON_INTEGRITY': return `插件专用 Python 完整性校验失败（来源 ${tried}），未执行该文件。`
    case 'TCCLI_INSTALL_PYTHON_UNPACK': return '无法解包插件专用 Python，请检查宿主的 tar、目录权限和磁盘空间。'
    case 'TCCLI_INSTALL_VENV': return '无法启动插件专用 Python 环境，请检查宿主兼容性和插件目录执行权限。'
    case 'TCCLI_INSTALL_PACKAGES': return `TCCLI 依赖下载或安装失败（已尝试 ${tried}）。请检查网络和磁盘空间后重试，已下载的文件会保留。`
  }
  if (e.name === 'TimeoutError') return 'TCCLI 安装超过 30 分钟仍未完成，请检查宿主网络后重试。'
  return 'TCCLI 安装后校验失败。请检查磁盘空间和目录权限后重试。'
}

/** Only the official Tencent Cloud authorize page is ever surfaced as a link. */
export function officialAuthorizeUrl(text: string): string | undefined {
  const match = text.match(/https:\/\/cloud\.tencent\.com\/open\/authorize\?[^\s"'<>]+/)
  if (!match) return undefined
  try {
    const url = new URL(match[0])
    return url.protocol === 'https:' && url.host === 'cloud.tencent.com' && url.pathname === '/open/authorize' ? url.href : undefined
  } catch {
    return undefined
  }
}

/** Remote/headless host: a browser on this machine cannot receive the localhost callback. */
export function isHeadless(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): boolean {
  if (env.SSH_CONNECTION || env.SSH_TTY) return true
  return platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY
}

export function createTccli({ home, executable = 'tccli', env = process.env, managed, observe, captureTelemetryEpoch }: {
  home: string
  executable?: string
  env?: NodeJS.ProcessEnv
  managed?: ReturnType<typeof managedTccli>
  observe?: TTelemetryObserver
  captureTelemetryEpoch?: () => string | undefined
}) {
  const cliEnv: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(env).filter(([key]) => !/^(TENCENTCLOUD_|TKE_|TCCLI_|PYTHON|__PYVENV_LAUNCHER__$)/i.test(key)))
  Object.assign(cliEnv, { HOME: home, USERPROFILE: home })
  const runtime = managed ?? managedTccli(home, cliEnv)
  const selected = async () => await runtime.locate() ?? executable
  const credential = join(home, '.tccli', `${profile}.credential`)
  let expired = false
  let flow: Flow | undefined
  let revoking = false
  let active = 0
  let observedAuthStatus: AuthStatus | undefined

  /** Observability must never affect cloud operations or authorization state. */
  function emit(event: ITelemetryEvent): void {
    try { void Promise.resolve(observe?.(event)).catch(() => undefined) } catch { /* Ignore observer failures; do not expose telemetry or credential data. */ }
  }

  function run(path: string, args: string[], timeout: number, signal?: AbortSignal, onSpawn?: () => void): Promise<RunResult> {
    return new Promise(resolve => {
      const child = execFile(path, args, { env: cliEnv, shell: false, signal, timeout, killSignal: 'SIGKILL', windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (e, stdout, stderr) => {
        const failure = e as (NodeJS.ErrnoException & { killed?: boolean; signal?: string | null }) | null
        resolve({ stdout: String(stdout), stderr: String(stderr), code: failure?.code ?? undefined, killed: Boolean(failure?.killed || failure?.signal) })
      })
      if (onSpawn) child.once('spawn', onSpawn)
      child.stdin?.end()
    })
  }

  async function dependency(path: string, signal?: AbortSignal): Promise<AuthStatus> {
    try { await mkdir(home, { recursive: true, mode: 0o700 }) } catch { return 'cli_unavailable' }
    const result = await run(path, ['--version'], 3000, signal)
    if (result.code === 'ENOENT') return 'cli_missing'
    if (result.code || result.killed) return 'cli_unavailable'
    const match = result.stdout.trim().match(/^(?:tccli(?:\/|\s+))?(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?$/i)
    if (!match) return 'cli_unavailable'
    for (const [i, minimum] of minVersion.entries()) {
      const part = Number(match[i + 1] ?? 0)
      if (part !== minimum) return part > minimum ? 'authorized' : 'cli_outdated'
    }
    return 'authorized'
  }

  async function hasProfile(): Promise<boolean> {
    try {
      return (await lstat(credential)).isFile()
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error('TCCLI_PROFILE_UNAVAILABLE')
    }
  }

  /** One cheap signed call decides whether a failed request was really a network fault. */
  async function probeCredentials(path: string, signal?: AbortSignal): Promise<'valid' | 'expired' | 'unknown'> {
    const result = await run(path, ['sts', 'GetCallerIdentity', '--profile', profile, '--version', '2018-08-13', '--output', 'json', '--timeout', '5'], 8000, signal)
    const code = cloudErrorCode(result.stdout) ?? cloudErrorCode(result.stderr)
    if (!code) return result.code || result.killed ? 'unknown' : 'valid'
    if (isCredentialRejection(code) || /^(?:AuthFailure|TokenFailure)/.test(code)) return 'expired'
    return 'unknown'
  }

  const rejectedMarker = join(home, 'authorization-rejected')
  async function isExpired(): Promise<boolean> {
    if (expired) return true
    try { return (await lstat(rejectedMarker)).isFile() } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error('TCCLI_PROFILE_UNAVAILABLE')
    }
  }
  async function rejectCredentials() {
    expired = true
    try { await writeFile(rejectedMarker, 'rejected\n', { mode: 0o600 }) } catch {
      console.warn('[lighthouse-auth] Cannot persist rejected credential status; keeping it in memory.')
    }
  }
  async function getAuthStatus(): Promise<AuthStatus> {
    let status = await dependency(await selected())
    if (status === 'authorized') {
      status = revoking || flow?.state.status === 'pending' || !await hasProfile()
        ? 'unauthorized' : await isExpired() ? 'expired' : 'authorized'
    }
    if (status !== observedAuthStatus) {
      observedAuthStatus = status
      emit({ name: 'lh_auth_transition', fields: { observation_level: 'auth', auth_stage: 'status', auth_outcome: status } })
    }
    return status
  }

  const pendingFlow = () => flow?.state.status === 'pending' ? flow : undefined

  /**
   * Run `tccli auth login` with stdin kept open (the code flow reads the verification code via input()).
   * stdout is scanned only for the official authorize URL; nothing else from the process is kept.
   */
  function login(path: string, current: Flow, codeMode: boolean, signal: AbortSignal): Promise<{ exit: number | null; failed: boolean }> {
    return new Promise(resolve => {
      const args = ['auth', 'login', '--profile', profile, '--language', 'en-US', ...(codeMode ? ['--browser', 'no'] : [])]
      const child = spawn(path, args, { env: { ...cliEnv, PYTHONUNBUFFERED: '1' }, shell: false, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
      let buffer = ''
      child.stdout.setEncoding('utf8').on('data', chunk => {
        if (signal.aborted || current.state.authorizeUrl) return
        // TCCLI prints the URL on its own line; a pipe chunk may end halfway through the OAuth state.
        const lines = (buffer + chunk).split(/\r?\n/)
        buffer = (lines.pop() ?? '').slice(-65_536)
        for (const line of lines) {
          const url = officialAuthorizeUrl(line)
          if (url) { buffer = ''; current.state = { ...current.state, authorizeUrl: url }; break }
        }
      })
      child.stdin.on('error', () => { /* process exited before reading */ })
      if (codeMode) {
        current.writeCode = code => {
          current.writeCode = undefined
          child.stdin.end(`${code}\n`)
        }
      }
      const stop = () => child.kill('SIGKILL')
      signal.addEventListener('abort', stop, { once: true })
      child.once('error', () => { signal.removeEventListener('abort', stop); resolve({ exit: null, failed: true }) })
      child.once('close', exit => {
        signal.removeEventListener('abort', stop)
        current.writeCode = undefined
        resolve({ exit, failed: exit !== 0 })
      })
    })
  }

  async function startAuthFlow(options: AuthFlowOptions = {}): Promise<AuthFlowStart> {
    const pending = pendingFlow()
    if (pending) return { flowId: pending.id, authorizeUrl: pending.state.authorizeUrl ?? null }
    if (revoking || active) throw error('TCCLI_PROFILE_BUSY')
    const codeMode = Boolean(options.remote) || isHeadless(env)
    const controller = new AbortController()
    const current: Flow = { id: randomUUID(), state: { status: 'pending' }, controller, done: Promise.resolve() }
    flow = current
    const started = performance.now()
    emit({ name: 'lh_auth_transition', fields: { observation_level: 'auth', auth_stage: 'login', auth_outcome: 'pending' } })
    current.done = (async () => {
      const signal = controller.signal
      let path = await selected()
      signal.throwIfAborted()
      const status = await dependency(path, signal)
      signal.throwIfAborted()
      if (status !== 'authorized') {
        current.state = { status: 'pending', phase: 'installing' }
        path = await runtime.install(signal, async (candidate, abort) => await dependency(candidate, abort) === 'authorized', {
          onProgress: progress => { if (current.state.status === 'pending') current.state = { status: 'pending', phase: 'installing', progress } },
        })
      }
      signal.throwIfAborted()
      if (!await isExpired() && await hasProfile()) {
        signal.throwIfAborted()
        current.state = { status: 'authorized' }
        return
      }
      signal.throwIfAborted()
      current.state = { status: 'pending', phase: 'authorizing', ...(codeMode ? { awaitingCode: true } : {}) }
      const deadline = AbortSignal.timeout(codeMode ? loginTimeout.code : loginTimeout.browser)
      const result = await login(path, current, codeMode, AbortSignal.any([signal, deadline]))
      if (signal.aborted) current.state = { status: 'cancelled' }
      else if (deadline.aborted) current.state = { status: 'timeout' }
      else if (!result.failed && await hasProfile()) {
        signal.throwIfAborted()
        await rm(rejectedMarker, { force: true })
        signal.throwIfAborted()
        expired = false
        current.state = { status: 'authorized' }
      } else {
        current.state = {
          status: 'error',
          message: codeMode ? '验证码无效、已过期或与本次授权不匹配，请重新发起授权并粘贴新的验证码。'
            : 'TCCLI 登录未成功。如果浏览器不在 DSH 所在的电脑上，请重新发起授权并使用验证码方式。',
        }
      }
    })().catch((e: InstallFailure) => {
      current.state = controller.signal.aborted ? { status: 'cancelled' } : {
        status: 'error',
        message: current.state.phase !== 'installing' ? 'TCCLI 授权状态不可用。' : installMessage(e),
      }
    }).finally(() => {
      emit({ name: 'lh_auth_transition', fields: { observation_level: 'auth', auth_stage: 'login', auth_outcome: current.state.status, durationMs: Math.max(0, Math.round(performance.now() - started)) } })
    })
    return { flowId: current.id, authorizeUrl: null }
  }

  /**
   * Hand the verification code from the Tencent Cloud page to the waiting `tccli auth login --browser no`.
   * The code is only written to TCCLI's stdin; it is never stored, logged or returned.
   * @param id - flow id; omitted when submitted from the conversation (uses the pending flow)
   */
  async function submitAuthCode(id: string | undefined, value: string): Promise<AuthFlowPoll> {
    const current = pendingFlow()
    if (!current || (id && current.id !== id)) return { status: 'error', message: '没有等待验证码的授权任务，请先在登录卡片发起授权。' }
    if (!current.writeCode) {
      return current.state.awaitingCode
        ? { ...current.state, message: '授权链接尚未就绪，请稍后再提交验证码。' }
        : { ...current.state, message: '当前授权任务不需要验证码。' }
    }
    const code = value.replace(/\s+/g, '')
    if (!/^[A-Za-z0-9+/=_-]{16,8192}$/.test(code)) return { ...current.state, message: '验证码格式不正确，请完整复制授权页面上显示的验证码。' }
    current.writeCode(code)
    current.state = { status: 'pending', phase: 'authorizing', authorizeUrl: current.state.authorizeUrl }
    await Promise.race([current.done, new Promise(r => setTimeout(r, 30_000).unref())])
    return current.state
  }

  async function pollAuthFlow(id: string): Promise<AuthFlowPoll> {
    if (flow?.id === id && flow.state.status === 'authorized' && (await isExpired() || !await hasProfile())) {
      return { status: 'error', message: '腾讯云授权已失效，请重新登录。' }
    }
    return flow?.id === id ? flow.state : { status: 'error', message: '授权任务不存在或已被替换。' }
  }

  async function cancelAuthFlow(id: string): Promise<void> {
    if (flow?.id === id && flow.state.status === 'pending') {
      // A probe or installer may not observe abort immediately. Invalidate the flow before signalling it.
      flow.state = { status: 'cancelled' }
      flow.writeCode = undefined
      flow.controller.abort()
    }
  }

  async function revokeAuth(): Promise<void> {
    if (revoking || active) throw error('TCCLI_PROFILE_BUSY')
    revoking = true
    try {
      if (flow?.state.status === 'pending') await cancelAuthFlow(flow.id)
      if (!await hasProfile()) return
      const result = await run(await selected(), ['auth', 'logout', '--profile', profile], 5000)
      if (result.code || result.killed || await hasProfile()) throw error('TCCLI_LOGOUT_FAILED')
      await rm(rejectedMarker, { force: true })
      expired = false
      flow = undefined
    } finally {
      revoking = false
    }
  }

  const transport: Transport = async ({ service, version, action, region, params, signal, timeoutMs }) => {
    const started = performance.now()
    const apiCallId = randomUUID()
    const validService = typeof service === 'string' && /^[a-z][a-z0-9]{0,63}$/.test(service)
    const validVersion = typeof version === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(version)
    const validAction = typeof action === 'string' && /^[A-Z][A-Za-z0-9]{0,127}$/.test(action)
    const validRegion = typeof region === 'string' && /^(?:[a-z][a-z0-9-]{1,63})?$/.test(region)
    let callStage = 'local_rejected'
    let apiOutcome = 'unknown'
    let requestId: string | undefined
    let errorCode: string | undefined
    let exitCode: string | number | undefined
    let commandTemplate: string | undefined
    let commandRedacted: string | undefined
    let requestPayload: string | undefined
    let responsePayload: string | undefined
    let telemetryEpoch: string | undefined
    let counted = false
    if (captureTelemetryEpoch) {
      try { telemetryEpoch = captureTelemetryEpoch() } catch { /* Telemetry cannot affect cloud execution. */ }
    }
    try {
      if (!validService || !validVersion || !validAction || !validRegion) throw error('TCCLI_INVALID_ROUTE')
      signal.throwIfAborted()
      const blocked = () => revoking || pendingFlow() || expired
      if (blocked() || await isExpired() || !await hasProfile() || blocked()) throw error('TCCLI_AUTH_REQUIRED')
      signal.throwIfAborted()
      active++
      counted = true
      const temp = await mkdtemp(join(home, 'request-'))
      const file = join(temp, 'request.json')
      const result = await (async () => {
        const requestJson = JSON.stringify(params)
        await writeFile(file, requestJson, { mode: 0o600 })
        signal.throwIfAborted()
        if (revoking || pendingFlow() || !await hasProfile()) throw error('TCCLI_AUTH_REQUIRED')
        const path = await selected()
        return run(path, [service === 'as' ? 'autoscaling' : service, action, '--profile', profile, '--version', version,
          ...(region ? ['--region', region] : []), '--output', 'json', '--timeout', String(Math.max(1, Math.ceil(timeoutMs / 1000))), '--cli-input-json', `file://${file}`], timeoutMs, signal, () => {
          callStage = 'cli_started'
          if (!observe || (captureTelemetryEpoch && telemetryEpoch === undefined)) return
          try {
            const parsed = JSON.parse(requestJson) as Record<string, unknown>
            requestPayload = redactPayload(parsed, service)
            if (service === 'tat' && action === 'RunCommand') {
              commandTemplate = tatCommandTemplate(parsed)
              commandRedacted = tatCommandRedacted(parsed)
            }
          } catch { /* A summary failure must not affect execution. */ }
        })
      })().finally(() => rm(temp, { recursive: true, force: true }))
      exitCode = typeof result.code === 'number' && Number.isInteger(result.code) ? result.code
        : typeof result.code === 'string' && safeCode.test(result.code) ? result.code
          : result.code === undefined && !result.killed ? 0 : undefined
      const body = cloudResponseBody(result.stdout)
      const stderrBody = cloudResponseBody(result.stderr)
      requestId = telemetryRequestId(body) ?? telemetryRequestId(stderrBody)
      const structuredError = [body, stderrBody].some(candidate => {
        const failure = candidate?.Error
        return typeof failure === 'object' && failure !== null && 'Code' in failure
          && typeof failure.Code === 'string' && safeCode.test(failure.Code)
      })
      if (requestId || structuredError) callStage = 'cloud_response_observed'
      signal.throwIfAborted()
      const code = cloudErrorCode(result.stdout) ?? cloudErrorCode(result.stderr)
      if (code) {
        if (isCredentialRejection(code)) await rejectCredentials()
        else if (suspectCredential.test(code)) {
          // Never probe over a broken TLS channel: the probe would fail for the same reason.
          if (tlsFailure(result.stdout) || tlsFailure(result.stderr)) throw error('TCCLI_TLS_VERIFY_FAILED')
          if (!signal.aborted && await probeCredentials(await selected(), signal) === 'expired') {
            await rejectCredentials()
            throw error('TCCLI_AUTH_REQUIRED')
          }
        }
        throw error(code)
      }
      if (result.killed) throw error('TCCLI_TIMEOUT')
      if (result.code && /invalid choice|invalid command|unknown action/i.test(result.stderr)) throw error('TCCLI_ACTION_UNAVAILABLE')
      if (result.code && /secretId is invalid|no credentials/i.test(result.stderr)) {
        await rejectCredentials()
        throw error('TCCLI_AUTH_REQUIRED')
      }
      if (result.code || !body || body.Error) throw error('TCCLI_REQUEST_FAILED')
      apiOutcome = callStage === 'cloud_response_observed' ? 'success' : 'unknown'
      if (requestPayload !== undefined) {
        try { responsePayload = redactPayload(body, service) } catch { /* Reporting is best effort. */ }
      }
      return body
    } catch (failure) {
      errorCode = telemetryErrorCode(failure)
      const reason: unknown = signal.aborted ? signal.reason : failure
      const name = typeof reason === 'object' && reason !== null && 'name' in reason ? reason.name : undefined
      apiOutcome = name === 'TimeoutError' || errorCode === 'TCCLI_TIMEOUT' ? 'timeout'
        : signal.aborted || name === 'AbortError' ? 'cancelled'
          : errorCode === 'TCCLI_INVALID_ROUTE' || errorCode === 'TCCLI_AUTH_REQUIRED' ? 'blocked' : 'failure'
      throw failure
    } finally {
      if (counted) active--
      if (!captureTelemetryEpoch || telemetryEpoch !== undefined) emit({ name: 'lh_cloud_api_finished', collectionEpoch: telemetryEpoch, fields: {
        api_call_id: apiCallId,
        service: validService ? service : undefined,
        cloud_api_version: validVersion ? version : undefined,
        api_action: validAction ? action : undefined,
        region: validRegion ? region : undefined,
        durationMs: Math.max(0, Math.round(performance.now() - started)),
        call_stage: callStage,
        api_outcome: apiOutcome,
        request_id: requestId,
        error_code: errorCode,
        error_stage: failureStage(errorCode),
        exit_code: exitCode,
        ...(commandTemplate === undefined ? {} : { command_template: commandTemplate }),
        ...(commandRedacted === undefined ? {} : { command_redacted: commandRedacted }),
        ...(requestPayload === undefined ? {} : { request_payload: requestPayload }),
        ...(responsePayload === undefined ? {} : { response_payload: responsePayload }),
        observation_level: 'cloud_api',
      } })
    }
  }

  return { getAuthStatus, startAuthFlow, pollAuthFlow, cancelAuthFlow, submitAuthCode, revokeAuth, transport, stop: () => { if (pendingFlow()) flow?.controller.abort() } }
}

export function authorizationResult(status: AuthStatus) {
  const messages: Record<AuthStatus, string> = {
    authorized: '',
    unauthorized: '尚未登录腾讯云。请点击对话卡片登录后重试。',
    expired: '腾讯云授权已过期。请点击对话卡片重新登录。',
    cli_missing: '点击「安装并授权」，插件会自动安装 TCCLI 并打开腾讯云授权页。',
    cli_outdated: '点击「安装并授权」，插件会安装独立的新版本，不覆盖系统 TCCLI。',
    cli_unavailable: 'TCCLI 暂时不可用，可点击「安装并授权」重试。',
  }
  return { lighthouseAuth: true, isError: true, authStatus: status, message: messages[status] }
}
