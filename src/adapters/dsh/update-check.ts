import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { readFileSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const pkg = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'))
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000
// 使用 GitHub Releases 的 latest 重定向，避免 GitHub API 的匿名限流。
const UPDATE_REPOSITORY = 'zzAbel/dsh-lighthouse-expert'
const UPDATE_SOURCE_URL = `https://github.com/${UPDATE_REPOSITORY}/releases/latest`
const RELEASE_TAG = /\/releases\/tag\/v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/

interface IUpdateResult {
  current: string
  status: 'unavailable' | 'up-to-date' | 'update-available'
  reason: string
  candidate?: string
}

/**
 * 比较 SemVer 版本，支持 prerelease；返回正数表示 a 更新，0 表示相同。
 * 无法解析任一版本时返回 NaN，由调用方按不可用处理。
 */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(v.trim())
    return m ? { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : undefined } : undefined
  }
  const pa = parse(a), pb = parse(b)
  if (!pa || !pb) return NaN
  for (let i = 0; i < 3; i++) if (pa.core[i] !== pb.core[i]) return pa.core[i] - pb.core[i]
  if (!pa.pre && !pb.pre) return 0
  if (!pa.pre) return 1
  if (!pb.pre) return -1
  for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
    const x = pa.pre[i], y = pb.pre[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y)
    if (nx && ny) { const diff = Number(x) - Number(y); if (diff) return diff }
    else if (nx !== ny) return nx ? -1 : 1
    else if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

/** 查询官方更新源并比较版本；检查只读，永不安装。 */
export async function checkUpdate(fetcher: typeof fetch = fetch, sourceUrl = UPDATE_SOURCE_URL, signal?: AbortSignal): Promise<IUpdateResult> {
  const current = String(pkg.version)
  if (!sourceUrl) return { current, status: 'unavailable', reason: 'Official update source is not configured; this does not mean the installed version is latest.' }
  try {
    const timeout = AbortSignal.timeout(5000)
    // manual 重定向：只读 Location 里的 tag，不下载 release 页面正文。
    const response = await fetcher(sourceUrl, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      redirect: 'manual',
      headers: { 'user-agent': `dsh-lighthouse-expert/${current}`, accept: 'text/html' },
    })
    const redirecting = response.status >= 300 && response.status < 400
    const succeeded = response.status >= 200 && response.status < 300
    if (!redirecting && !succeeded) return { current, status: 'unavailable', reason: `Update source HTTP ${response.status}; no verified update release.` }
    const location = response.headers.get('location') ?? response.url ?? ''
    const candidate = RELEASE_TAG.exec(location)?.[1] ?? ''
    const order = compareVersions(candidate, current)
    if (Number.isNaN(order)) return { current, status: 'unavailable', reason: `Update source returned no parseable release tag: ${location || '(empty)'}.` }
    if (order > 0) return { current, status: 'update-available', candidate, reason: 'A newer official release is available. This check never installs automatically.' }
    return { current, status: 'up-to-date', candidate, reason: 'Installed version is not older than the latest official release.' }
  } catch { return { current, status: 'unavailable', reason: 'Update source unreachable; this does not mean the installed version is latest.' } }
}

/** 仅消费已完成检查，不访问更新源；旧安装、过期或损坏的缓存不能触发提醒。 */
export async function readCachedUpdate(statePath: string, now = Date.now()) {
  try {
    const state = JSON.parse(await readFile(statePath, 'utf8'))
    const { result, checkedAt } = state ?? {}
    if (typeof checkedAt !== 'number' || !Number.isFinite(checkedAt) || checkedAt > now || now - checkedAt > 2 * CHECK_INTERVAL_MS ||
      result?.current !== String(pkg.version) || result?.status !== 'update-available' ||
      typeof result.candidate !== 'string' || !(compareVersions(result.candidate, String(pkg.version)) > 0)) return null
    return { current: String(pkg.version), status: 'update-available', candidate: result.candidate,
      reason: typeof result.reason === 'string' ? result.reason : '', checkedAt }
  } catch {
    return null
  }
}

interface IUpdateSchedulerOptions<T> {
  statePath: string
  check: (signal: AbortSignal) => Promise<T>
  enabled?: boolean
  now?: () => number
  random?: () => number
  schedule?: (callback: () => Promise<void>, delay: number) => () => void
  warn?: (message: string) => void
}

/** 实例级单飞调度；先持久化尝试时间，再请求，失败和重启均受 24 小时间隔限制。 */
export function createUpdateScheduler<T>(options: IUpdateSchedulerOptions<T>) {
  const { statePath, check, enabled = true, now = Date.now, random = Math.random,
    warn = (message: string) => console.warn(`[lighthouse-update] ${message}`),
    schedule = (callback: () => Promise<void>, delay: number) => {
      const timer = setTimeout(() => { void callback() }, delay)
      timer.unref()
      return () => clearTimeout(timer)
    },
  } = options
  const controller = new AbortController()
  let started = false
  let disposed = false
  let lastAttemptAt: number | undefined
  let cancelTimer: (() => void) | undefined
  let inFlight: Promise<T | undefined> | undefined
  let lastResult: T | undefined
  let checkedAt: number | undefined

  async function persist(result?: T) {
    if (result !== undefined) {
      lastResult = result
      checkedAt = now()
    }
    await mkdir(dirname(statePath), { recursive: true, mode: 0o700 })
    const temporary = `${statePath}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, JSON.stringify({ lastAttemptAt, checkedAt, result: lastResult }), { mode: 0o600, flag: 'wx' })
      await rename(temporary, statePath)
    } finally {
      await rm(temporary, { force: true })
    }
  }

  async function loadAttempt(): Promise<boolean> {
    try {
      const data: unknown = JSON.parse(await readFile(statePath, 'utf8'))
      if (typeof data === 'object' && data !== null && 'lastAttemptAt' in data &&
        typeof data.lastAttemptAt === 'number' && Number.isFinite(data.lastAttemptAt) && data.lastAttemptAt >= 0) {
        lastAttemptAt = Math.max(lastAttemptAt ?? 0, data.lastAttemptAt)
        if ('checkedAt' in data && typeof data.checkedAt === 'number' && Number.isFinite(data.checkedAt) &&
          data.checkedAt <= now() && data.checkedAt >= (checkedAt ?? 0) && 'result' in data) {
          lastResult = data.result as T
          checkedAt = data.checkedAt
        }
      } else {
        warn('Invalid update state; starting a new check interval.')
      }
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true
      if (error instanceof SyntaxError) {
        warn('Corrupted update state; starting a new check interval.')
        return true
      }
      warn('Cannot read update state; background check deferred.')
      return false
    }
  }

  function queue(delay: number) {
    cancelTimer?.()
    cancelTimer = undefined
    if (!started || !enabled || disposed) return
    cancelTimer = schedule(async () => {
      try { await run(false) } catch { warn('Background update check failed; waiting for the next interval.') }
    }, delay)
  }

  function run(manual: boolean): Promise<T | undefined> {
    if (disposed) return Promise.resolve(undefined)
    if (inFlight) {
      // 后台预检可能因频控或存储错误跳过；手动请求不能把跳过当成检测结果。
      return manual ? inFlight.then(result => result === undefined && !disposed ? run(true) : result) : inFlight
    }
    cancelTimer?.()
    cancelTimer = undefined
    inFlight = (async () => {
      const readable = await loadAttempt()
      if (!manual && !readable) {
        lastAttemptAt = now()
        return undefined
      }
      if (disposed) return undefined
      // 时钟回拨或异常未来时间只延后一天，并修正落盘值，避免永久停止检查。
      if (!manual && lastAttemptAt !== undefined && lastAttemptAt > now()) {
        lastAttemptAt = now()
        try { await persist() } catch { warn('Cannot normalize update state; background check deferred.') }
      }
      if (!manual && lastAttemptAt !== undefined && now() - lastAttemptAt < CHECK_INTERVAL_MS) return undefined
      lastAttemptAt = now()
      try {
        await persist()
      } catch {
        warn('Cannot persist update attempt; background requests are skipped.')
        if (!manual) return undefined
      }
      if (disposed) return undefined
      const result = await check(controller.signal)
      if (!disposed) {
        try { await persist(result) } catch { warn('Cannot cache update result.') }
      }
      return result
    })().finally(() => {
      inFlight = undefined
      queue(Math.max(0, (lastAttemptAt ?? now()) + CHECK_INTERVAL_MS - now()))
    })
    return inFlight
  }

  return {
    start() {
      if (started || disposed) return
      started = true
      queue(30_000 + Math.floor(random() * 30_000))
    },
    checkNow: () => run(true),
    async stop() {
      disposed = true
      cancelTimer?.()
      cancelTimer = undefined
      controller.abort()
      try { await inFlight } catch { warn('Pending update check stopped.') }
    },
  }
}

/** 注册手动工具和随宿主卸载清理的后台任务；未发布正式来源时不启动调度。 */
export function registerUpdateCheck(ctx: Context, options: { backgroundUpdateCheck?: boolean } = {}) {
  const statePath = resolve(process.env.DSH_HOME || join(homedir(), '.dsh'), 'lighthouse-expert', 'update-check.json')
  const scheduler = createUpdateScheduler({
    statePath,
    enabled: (options.backgroundUpdateCheck ?? true) && Boolean(UPDATE_SOURCE_URL),
    check: signal => checkUpdate(fetch, UPDATE_SOURCE_URL, signal),
  })
  ctx.effect(() => {
    scheduler.start()
    return () => scheduler.stop()
  }, 'lighthouse-update-check')
  ctx.tools.register(defineTool({
    name: 'lighthouse_check_update',
    description: 'Check installed Lighthouse plugin version against the official release source. Read-only; never downloads, installs or changes profile. An unavailable response is not an up-to-date result; update-available never auto-installs.',
    parameters: {},
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => ({ ...value, kind: 'lighthouse-update' }),
    },
    async execute() {
      const result = UPDATE_SOURCE_URL ? await scheduler.checkNow() : await checkUpdate()
      return JSON.parse(JSON.stringify(result ?? { current: String(pkg.version), status: 'unavailable', reason: 'Update checker has stopped.' }))
    },
  }))
  ctx.inject(['skills'], c => {
    ;(c as any).skills.register({ name: 'lighthouse-plugin-update', description: '检测轻量云插件版本，确认后规划升级；不静默安装。', invocation: { modelInvocable: true, userInvocable: true }, source: 'bundled', content: `用户询问插件版本或更新时，调用 lighthouse_check_update。unavailable 不等于最新版。发现新版后说明当前和目标版本，询问是否升级；检查本身不是安装授权。升级来源仅为 ${UPDATE_REPOSITORY} 的 GitHub Release，先核实对应可安装资产，不要求用户默认自行提供安装包，不安装公共同名 npm 包或把源码压缩包当安装包。用户确认后，仅使用宿主实际提供并审批通过的工具；核对当前 profile、宿主兼容性、包身份和完整性，确保旧安装包和策略可恢复后才允许替换。保留 OAuth 数据和审批策略；重启宿主需单独确认，核实实际加载版本后才报告升级成功。若缺少可信资产、安全备份或宿主支持的升级接口，应说明具体阻塞，禁止先卸载再碰运气安装，也不要声称已具备自动回滚。低版本号测试包不得覆盖安装真实旧架构发行版。后台通知仅在正常对话结束后读取缓存，不触发额外联网或模型轮次。此 Skill 不采集或上报用户 query。` })
  })
  return { readCached: () => readCachedUpdate(statePath) }
}
