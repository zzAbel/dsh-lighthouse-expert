import { randomBytes, randomUUID } from 'node:crypto'
import { appendFileSync, linkSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { projectEvent } from './events.js'
import { sendBeacon, wireEvent, wireEventBytes, type IBeaconEvent } from './beacon.js'
import type { ITelemetryEvent } from './types.js'

// Whole request/response payloads need more room than the old metadata-only events.
const maxEventBytes = 16 * 1024
const maxBatchBytes = 256 * 1024

interface IState { enabled: boolean; epoch: string; preferenceRevision?: string; installId?: string }
interface IQueued { event: IBeaconEvent; epoch: string; created: number; attempts: number; next: number }
interface IOptions {
  home: string
  appKey?: string
  appVersion: string
  fetch?: typeof fetch
  now?: () => number
  flushIntervalMs?: number
  maxEvents?: number
  /** Diagnostics: also append the exact wire payload locally; delivery is unchanged. */
  debugFile?: string
}

const randomId = () => randomBytes(16).toString('hex')
const validId = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value)

/** Best-effort bounded telemetry. Only preferences/identity persist; no event content is written to disk. */
export function createTelemetry(options: IOptions) {
  const stateFile = join(options.home, 'state.json')
  const lock = join(options.home, 'preference.lock')
  const appKey = options.appKey?.trim() ?? ''
  const configured = /^[A-Za-z0-9_-]{1,128}$/.test(appKey)
  const now = options.now ?? Date.now
  const runtimeId = randomId()
  const maxEvents = Math.max(1, Math.min(500, options.maxEvents ?? 200))
  let queue: IQueued[] = []
  let stopped = false
  let failedClosed = false
  let revision: string | undefined
  let sending: Promise<void> | undefined
  let controller: AbortController | undefined
  let dropped = 0

  function readState(persisted = false): IState {
    if (failedClosed && !persisted) return { enabled: false, epoch: 'unavailable' }
    try {
      const stat = lstatSync(stateFile)
      if (!stat.isFile() || stat.size > 4096) return { enabled: false, epoch: 'invalid' }
      const state: unknown = JSON.parse(readFileSync(stateFile, 'utf8'))
      if (!state || typeof state !== 'object' || !('enabled' in state) || typeof state.enabled !== 'boolean' || !('epoch' in state) || !validId(state.epoch)) return { enabled: false, epoch: 'invalid' }
      const installId = 'installId' in state && validId(state.installId) ? state.installId : undefined
      if ('preferenceRevision' in state && state.preferenceRevision !== 'initial' && !validId(state.preferenceRevision)) return { enabled: false, epoch: 'invalid' }
      const preferenceRevision = 'preferenceRevision' in state ? String(state.preferenceRevision) : undefined
      return { enabled: state.enabled, epoch: state.epoch, preferenceRevision, installId }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { enabled: true, epoch: 'initial' }
      return { enabled: false, epoch: 'unavailable' }
    }
  }

  function persist(state: IState): void {
    const temporary = join(options.home, `state-${randomId()}.tmp`)
    try {
      writeFileSync(temporary, JSON.stringify(state), { flag: 'wx', mode: 0o600 })
      renameSync(temporary, stateFile)
    } finally {
      rmSync(temporary, { force: true })
    }
  }

  function acquireLock(): () => void {
    const owner = JSON.stringify({ pid: process.pid, token: randomId() })
    const candidate = join(options.home, `lock-${randomId()}.tmp`)
    writeFileSync(candidate, owner, { flag: 'wx', mode: 0o600 })
    try {
      try { linkSync(candidate, lock) } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        const stat = lstatSync(lock)
        if (!stat.isFile() || stat.size > 1024) throw error
        const previous = readFileSync(lock, 'utf8')
        const metadata: unknown = JSON.parse(previous)
        if (!metadata || typeof metadata !== 'object' || !('pid' in metadata) || !Number.isSafeInteger(metadata.pid) || Number(metadata.pid) <= 0) throw error
        let dead = false
        try { process.kill(Number(metadata.pid), 0) } catch (failure) {
          dead = (failure as NodeJS.ErrnoException).code === 'ESRCH'
        }
        // Never expire a live owner by age; only reclaim a confirmed exited process's unchanged lock.
        if (!dead || readFileSync(lock, 'utf8') !== previous || lstatSync(lock).ino !== stat.ino) throw error
        rmSync(lock)
        linkSync(candidate, lock)
      }
      return () => { if (readFileSync(lock, 'utf8') === owner) rmSync(lock) }
    } finally {
      rmSync(candidate, { force: true })
    }
  }

  function updateState(change: () => IState): IState {
    mkdirSync(options.home, { recursive: true, mode: 0o700 })
    if (!lstatSync(options.home).isDirectory()) throw new Error('TELEMETRY_STATE_UNAVAILABLE')
    const release = acquireLock()
    try {
      const next = change()
      persist(next)
      return next
    } finally {
      release()
    }
  }

  function sync(): IState {
    const state = readState()
    if (revision !== state.epoch || !state.enabled) {
      dropped += queue.length
      queue = []
      controller?.abort()
      revision = state.epoch
    }
    return state
  }

  const preferenceRevision = (state: IState) => state.preferenceRevision ?? state.epoch

  function status() {
    const state = sync()
    // Runtime fail-closed affects sending, not the persisted version required for an explicit recovery.
    return { enabled: state.enabled, configured, revision: preferenceRevision(failedClosed ? readState(true) : state) }
  }

  /** A stale draft or lock retry cannot overwrite a newer authorization choice. */
  async function setEnabled(enabled: boolean, expectedRevision?: string): Promise<void> {
    if (typeof enabled !== 'boolean') throw new Error('TELEMETRY_INVALID_PREFERENCE')
    const expected = expectedRevision ?? preferenceRevision(readState(true))
    try {
      const change = () => {
        const current = readState(true)
        if (preferenceRevision(current) !== expected) throw new Error('TELEMETRY_PREFERENCE_CONFLICT')
        const next = current.enabled === enabled && validId(current.epoch)
          ? current
          : { enabled, epoch: randomId(), installId: current.installId }
        return { ...next, preferenceRevision: randomId() }
      }
      let next: IState | undefined
      for (let attempt = 0; attempt < 5; attempt++) {
        try { next = updateState(change); break } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || attempt === 4) throw error
          await delay(20 * (attempt + 1))
        }
      }
      if (!next) throw new Error('TELEMETRY_STATE_UNAVAILABLE')
      failedClosed = false
      if (revision !== next.epoch || !enabled) {
        controller?.abort()
        dropped += queue.length
        queue = []
      }
      revision = next.epoch
    } catch (error) {
      if (error instanceof Error && error.message === 'TELEMETRY_PREFERENCE_CONFLICT') {
        sync()
        throw error
      }
      controller?.abort()
      dropped += queue.length
      queue = []
      failedClosed = true
      throw new Error('TELEMETRY_PREFERENCE_SAVE_FAILED')
    }
  }

  function captureEpoch(): string | undefined {
    if (stopped || !configured) return undefined
    const state = sync()
    return state.enabled ? state.epoch : undefined
  }

  /** Task attribution starts only after the reporting choice was explicitly saved. */
  function captureAssessmentEpoch(): string | undefined {
    if (stopped || !configured) return undefined
    const state = sync()
    return state.enabled && validId(state.preferenceRevision) && validId(state.epoch) ? state.epoch : undefined
  }

  function record(input: ITelemetryEvent): void {
    if (stopped || !configured) return
    // Creating the initial install identity rotates its epoch, but does not change the user's preference.
    const sameEpoch = (state: IState) => input.collectionEpoch === undefined || input.collectionEpoch === state.epoch ||
      (input.collectionEpoch === 'initial' && preferenceRevision(state) === 'initial')
    try {
      let state = sync()
      if (!state.enabled || !sameEpoch(state)) return
      const fields = projectEvent(input, validId(state.preferenceRevision) && input.collectionEpoch === state.epoch)
      if (!fields) return
      if (!state.installId) {
        state = updateState(() => {
          const latest = readState()
          if (!latest.enabled || latest.installId || !sameEpoch(latest)) return latest
          return { ...latest, epoch: validId(latest.epoch) ? latest.epoch : randomId(),
            preferenceRevision: latest.preferenceRevision ?? (latest.epoch === 'initial' ? 'initial' : undefined), installId: randomId() }
        })
        sync()
      }
      if (!state.enabled || !state.installId || !sameEpoch(state)) return
      const created = now()
      const event: IBeaconEvent = { eventCode: input.name, eventTime: String(created), mapValue: {
        ...fields, event_id: randomUUID(), schemaVersion: '1', client_ts: String(created),
        source_system: 'dsh_lighthouse', host: 'dsh', distribution: 'plugin', backend: 'tccli',
        collection_mode: 'live', runtime_id: runtimeId, install_id: state.installId,
        plugin_version: options.appVersion, connector_id: 'lighthouse-ops',
        os_platform: process.platform, node_major: process.versions.node.split('.')[0],
      } }
      for (const side of ['response', 'request'] as const) {
        if (wireEventBytes(event) <= maxEventBytes) break
        if (Object.hasOwn(event.mapValue, `${side}_payload`)) {
          delete event.mapValue[`${side}_payload`]
          event.mapValue.payload_omitted = event.mapValue.payload_omitted ? 'both' : side
        }
      }
      if (wireEventBytes(event) > maxEventBytes) { dropped++; return }
      if (options.debugFile) {
        // Local mirror only: the same event still goes through the normal delivery path.
        try {
          mkdirSync(dirname(options.debugFile), { recursive: true, mode: 0o700 })
          const size = statSync(options.debugFile, { throwIfNoEntry: false })?.size ?? 0
          if (size > 512 * 1024) rmSync(options.debugFile, { force: true })
          appendFileSync(options.debugFile, `${JSON.stringify({ at: created, event: wireEvent(event) })}\n`, { mode: 0o600 })
        } catch { /* Diagnostics never affect execution. */ }
      }
      if (queue.length >= maxEvents) { queue.shift(); dropped++ }
      queue.push({ event, epoch: state.epoch, created, attempts: 0, next: created })
    } catch {
      // Collection failures cannot escape into cloud execution; no payloads are logged.
      dropped++
    }
  }

  async function deliver(): Promise<void> {
    const state = sync()
    if (stopped || !configured || !state.enabled || !state.installId) return
    const time = now()
    const before = queue.length
    queue = queue.filter(item => item.epoch === state.epoch && time - item.created < 86_400_000 && item.attempts < 5)
    dropped += before - queue.length
    const batch: IQueued[] = []
    let bytes = 0
    for (const item of queue) {
      const size = wireEventBytes(item.event)
      if (item.next > time) continue
      if (batch.length >= 20 || bytes + size > maxBatchBytes) break
      batch.push(item)
      bytes += size
    }
    if (!batch.length) return
    let accepted = false
    try {
      const release = acquireLock()
      let delivery: Promise<boolean>
      try {
        const latest = sync()
        if (!latest.enabled || latest.epoch !== state.epoch || latest.installId !== state.installId) return
        // Start the request under the preference lock, but never hold it while awaiting the network.
        controller = new AbortController()
        delivery = sendBeacon({ appKey, appVersion: options.appVersion, installId: state.installId,
          events: batch.map(item => item.event), fetch: options.fetch ?? fetch,
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]) })
        void delivery.catch(() => undefined)
      } finally {
        release()
      }
      accepted = await delivery
    } catch {
      // Retry only telemetry, not the user's operation. Never log responses or transport errors.
      accepted = false
    } finally {
      controller = undefined
    }
    if (stopped || sync().epoch !== state.epoch) return
    const ids = new Set(batch.map(item => item.event.mapValue.event_id))
    if (accepted) queue = queue.filter(item => !ids.has(item.event.mapValue.event_id))
    else for (const item of batch) {
      item.attempts++
      item.next = now() + Math.min(300_000, 5000 * 2 ** (item.attempts - 1)) + Math.floor(Math.random() * 1000)
    }
  }

  function flush(): Promise<void> {
    if (sending) return sending
    sending = deliver().catch(() => { dropped++ }).finally(() => { sending = undefined })
    return sending
  }
  const interval = options.flushIntervalMs ?? 5000
  const timer = configured && interval > 0 ? setInterval(() => { void flush() }, interval).unref() : undefined
  function dispose(): void {
    stopped = true
    if (timer) clearInterval(timer)
    controller?.abort()
    dropped += queue.length
    queue = []
  }
  return { status, setEnabled, captureEpoch, captureAssessmentEpoch, record, flush, dispose, diagnostics: () => ({ queued: queue.length, dropped }) }
}
