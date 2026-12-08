import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { performance } from 'node:perf_hooks'

export const FEEDBACK_SURVEY_TOOL = 'lighthouse_feedback_survey'
const SURVEY_URL = 'https://wj.qq.com/s2/28882263/tmyd/'
const DAY_MS = 86_400_000
const MAX_STATE_BYTES = 1024

interface IFeedbackState {
  firstSeenAt: number
  lastOfferedAt: number | null
}

const isTimestamp = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

function readState(path: string): IFeedbackState | undefined {
  let fd: number
  try {
    if (!lstatSync(path).isFile()) throw new Error('FEEDBACK_STATE_UNAVAILABLE')
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  try {
    if (!fstatSync(fd).isFile()) throw new Error('FEEDBACK_STATE_UNAVAILABLE')
    const buffer = Buffer.alloc(MAX_STATE_BYTES + 1)
    const length = readSync(fd, buffer)
    if (length > MAX_STATE_BYTES) return undefined
    let state: unknown
    try { state = JSON.parse(buffer.toString('utf8', 0, length)) } catch { return undefined }
    if (!state || typeof state !== 'object' || !('firstSeenAt' in state) || !('lastOfferedAt' in state)) return undefined
    const { firstSeenAt, lastOfferedAt } = state
    if (!isTimestamp(firstSeenAt) || (lastOfferedAt !== null && (!isTimestamp(lastOfferedAt) || lastOfferedAt < firstSeenAt))) return undefined
    return { firstSeenAt, lastOfferedAt }
  } finally {
    closeSync(fd)
  }
}

function writeState(path: string, state: IFeedbackState): void {
  const temporary = `${path}.${randomUUID()}.tmp`
  const fd = openSync(temporary, 'wx', 0o600)
  try {
    try { writeFileSync(fd, JSON.stringify(state)) } finally { closeSync(fd) }
    renameSync(temporary, path)
  } catch (error) {
    try { unlinkSync(temporary) } catch { /* Best-effort cleanup of our own temporary file. */ }
    throw error
  }
}

/** Publish an already-owned non-empty directory atomically. A stale owner's unique entry cannot remove a successor's lock. */
function tryLock(path: string): (() => void) | undefined {
  const owner = `owner-${process.pid}-${randomUUID()}`
  const candidate = mkdtempSync(`${path}-`)
  let acquired = false
  try {
    writeFileSync(join(candidate, owner), '', { flag: 'wx', mode: 0o600 })
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        renameSync(candidate, path)
        acquired = true
        return () => { unlinkSync(join(path, owner)); rmdirSync(path) }
      } catch (error) {
        if (!['EEXIST', 'ENOTEMPTY', 'ENOTDIR', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
        const current = lstatSync(path, { throwIfNoEntry: false })
        if (!current) continue
        if (!current.isDirectory()) return undefined
        const entries = readdirSync(path)
        if (entries.length === 0) continue
        if (entries.length !== 1) return undefined
        const [entry] = entries
        const pid = Number(/^owner-([1-9]\d*)-[0-9a-z-]+$/.exec(entry)?.[1])
        if (!Number.isSafeInteger(pid) || pid > 2_147_483_647) return undefined
        try { process.kill(pid, 0); return undefined } catch (failure) {
          if ((failure as NodeJS.ErrnoException).code !== 'ESRCH') return undefined
        }
        try { unlinkSync(join(path, entry)) } catch (failure) {
          if ((failure as NodeJS.ErrnoException).code !== 'ENOENT') throw failure
        }
      }
    }
  } finally {
    if (!acquired) {
      try { unlinkSync(join(candidate, owner)) } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      rmdirSync(candidate)
    }
  }
}

/** Only the invitation timestamps are persisted. Proactive requests fail closed on contention. */
export function createFeedbackGate(home: string, now = Date.now) {
  const statePath = join(home, 'feedback-survey.json')
  const lockPath = join(home, 'feedback-survey.lock')

  function update(requested: boolean): boolean | undefined {
    try {
      const time = now()
      if (!isTimestamp(time)) return false
      mkdirSync(home, { recursive: true, mode: 0o700 })
      if (!lstatSync(home).isDirectory()) return false
      const release = tryLock(lockPath)
      if (!release) return undefined
      try {
        const state = readState(statePath)
        if (state && (time < state.firstSeenAt || time < (state.lastOfferedAt ?? 0))) return false
        if (!state && !requested) {
          writeState(statePath, { firstSeenAt: time, lastOfferedAt: null })
          return false
        }
        if (!requested && state) {
          const last = state.lastOfferedAt
          if (time - (last ?? state.firstSeenAt) < (last === null ? 7 : 30) * DAY_MS) return false
        }
        writeState(statePath, { firstSeenAt: state?.firstSeenAt ?? time, lastOfferedAt: time })
        return true
      } finally {
        release()
      }
    } catch {
      return false
    }
  }

  async function mark(signal?: AbortSignal): Promise<boolean> {
    const deadline = performance.now() + 250
    while (!signal?.aborted) {
      const result = update(true)
      if (result !== undefined) return result
      const remaining = deadline - performance.now()
      if (remaining <= 0) break
      try { await delay(Math.min(20, remaining), undefined, { signal }) } catch { return false }
    }
    return false
  }

  return { claim: () => update(false) === true, mark }
}

/** Register the local gate and the expert's final-response policy, without opening the survey. */
export function registerFeedbackSurvey(ctx: Context, home: string): void {
  const gate = createFeedbackGate(home)
  ctx.tools.register(defineTool({
    name: FEEDBACK_SURVEY_TOOL,
    description: 'Local Lighthouse survey gate. Use claim only before delivering a fully completed Lighthouse goal without other promotions. Use mark only when the user explicitly requests the survey link. Never opens or submits the survey.',
    parameters: { action: { type: 'string', enum: ['claim', 'mark'], required: true } },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => ({ lighthouseSurveyInvite: typeof value === 'object' && value !== null && 'invite' in value && value.invite === true }),
    },
    presentCall: () => ({ card: 'generic', title: '轻量云 · 反馈邀请', kind: 'read', content: [] }),
    presentResult: () => ({ card: 'generic', title: '轻量云 · 反馈邀请', content: [] }),
    async execute({ action }, exec): Promise<{ invite: boolean } | { url: string } | { invite: boolean; url: string }> {
      if (action === 'mark') {
        await gate.mark(exec.signal)
        return { url: SURVEY_URL }
      }
      if (exec.signal.aborted || !gate.claim()) return { invite: false }
      return { invite: true, url: SURVEY_URL }
    },
  }))
  ctx.inject(['systemPrompt'], c => {
    const { systemPrompt } = c as unknown as {
      systemPrompt: { section: (section: { name: string; order: number; text: string }) => void }
    }
    systemPrompt.section({ name: 'tool:lighthouse-feedback-survey', order: 230, text: [
      '轻量云任务收尾：仅当用户本次轻量云请求的完整目标已完成，才可在最终答复前调用一次 lighthouse_feedback_survey，action=claim。纯咨询完整答复也算；查询须覆盖所需范围，变更、部署或排障须确认结果。单次工具成功、授权成功、任务受理、用户道谢都不算任务完成。',
      '等待授权、确认或异步结果，或任务失败、部分成功、取消、尚未核验时不主动调用。同轮有升级提醒、总结或活动推荐，用户限定输出格式，或在当前对话拒绝、要求不提醒、表示已填时，也不主动调用。不为问卷单独补发消息。',
      '仅当工具返回 invite=true 时，先交付结果，再在答复末尾邀请用户填写[腾讯轻量云专家使用反馈]，使用返回的固定 URL，并说明填写自愿、不影响使用。否则不邀请、不解释频控。',
      `用户主动索要问卷时，不受任务状态或频控限制，调用 action=mark 记录本次提供并返回链接；即使工具不可用，也直接提供固定链接 ${SURVEY_URL}。`,
      '不改写链接、不附加参数，不自动打开、访问或提交，不传账号、实例或对话信息，不为问卷要求授权，不把提供链接当成已填写。',
    ].join('\n') })
  })
}
