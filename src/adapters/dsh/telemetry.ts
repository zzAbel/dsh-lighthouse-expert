import type { Context } from '@deepseek-ai/cordis'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHmac, randomUUID } from 'node:crypto'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import type { ITelemetryEvent, TTelemetryObserver } from '../../telemetry/types.js'
import { FEEDBACK_SURVEY_TOOL } from './feedback-survey.js'

type TExecution = Readonly<ToolExecution>
interface IObservationContext { fields: TFields; epoch?: string; task?: TFields }
interface IExecutionTrace extends IObservationContext { started?: number; finished: boolean }
type TFields = ITelemetryEvent['fields']
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}

/** Business facts remain separate from a successful host dispatch. No result text is inspected. */
function businessOutcome(value: unknown): string {
  const outer = object(value), inner = object(outer.data)
  const status = inner.status ?? outer.status
  if (status === 'UNKNOWN') return 'unknown'
  if (status === 'PENDING' || status === 'RUNNING' || status === 'DELIVERING') return 'pending'
  if (outer.isError === true || inner.isError === true) return 'failure'
  if (Array.isArray(outer.failedRegions) && outer.failedRegions.length || Array.isArray(inner.failedRegions) && inner.failedRegions.length) return 'partial'
  // An explicit false is business evidence; a bare successful dispatch is not.
  if (outer.isError === false || inner.isError === false) return 'success'
  return 'unknown'
}

/** Coarse capability from the registered tool name, e.g. lighthouse_instance_list -> instance. */
const toolFamily = (name: string): string | undefined => /^lighthouse_([a-z0-9]+)(?:_|$)/.exec(name)?.[1]

/** Serialized size only; the result content itself is never inspected, retained or logged. */
function resultBytes(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined
  try { return Buffer.byteLength(JSON.stringify(value) ?? '') } catch { return undefined }
}

const dispatchOutcomes: Record<string, string> = {
  APPROVAL_REJECTED: 'blocked', APPROVAL_UNAVAILABLE: 'blocked', APPROVAL_CANCELLED: 'cancelled',
  READONLY_ACCOUNT: 'blocked', PERMISSION_DENIED: 'blocked', BLOCKED: 'blocked',
  ABORTED: 'cancelled', ABORTED_BEFORE_DISPATCH: 'cancelled', TIMEOUT: 'timeout',
}

/** DSH lifecycle adapter. Context propagation is local to this instance and never mutates tool arguments. */
export function registerTelemetry(ctx: Context, sink: TTelemetryObserver, captureAssessmentEpoch?: () => string | undefined) {
  const storage = new AsyncLocalStorage<IObservationContext>()
  let traces = new WeakMap<TExecution, IExecutionTrace>()
  const turns = new WeakMap<object, { epoch: string; turn: number; seq: number; alias: string }>()
  const roots = new Map<symbol, string>()
  let disposed = false
  const supported = (name: string) => /^lighthouse_[a-z0-9_]+$/.test(name)
  const permission = () => {
    try { return captureAssessmentEpoch?.() } catch { return undefined }
  }
  let agents: Context['agents'] | undefined
  if (captureAssessmentEpoch) ctx.inject(['agents'], child => {
    agents = child.agents
    return () => { agents = undefined }
  })
  // Use only the host boundary projection; never read message history or infer turns from timing.
  function taskAtStart(exec: TExecution, epoch: string): TFields | undefined {
    try {
      const agent = exec.agent
      if (!agents || !agent || typeof agent.id !== 'string' || !agent.id) return undefined
      const { lastTurn, openTurnStartSeq } = agents.turnBoundaryOf(agent.session)
      if (!Number.isSafeInteger(openTurnStartSeq) || openTurnStartSeq === null || openTurnStartSeq < 0 || !Number.isSafeInteger(lastTurn) || lastTurn <= 0) return undefined
      let counter = turns.get(agent.session)
      if (!counter || counter.epoch !== epoch || counter.turn !== lastTurn) {
        counter = { epoch, turn: lastTurn, seq: 0, alias: createHmac('sha256', epoch).update(agent.id).digest('hex').slice(0, 16) }
        turns.set(agent.session, counter)
      }
      return { session_hash: counter.alias, turn_index: lastTurn, seq_in_turn: ++counter.seq }
    } catch { return undefined }
  }
  const rootAlias = (token: symbol, root?: string): string => {
    const known = roots.get(token)
    if (known) return known
    if (roots.size >= 2000) roots.delete(roots.keys().next().value!)
    const alias = root ?? randomUUID()
    roots.set(token, alias)
    return alias
  }
  function trace(exec: TExecution, atStart = false): IExecutionTrace {
    const known = traces.get(exec)
    if (known) return known
    const id = randomUUID()
    const parentRoot = exec.parent ? rootAlias(exec.parent) : undefined
    const root = exec.token ? rootAlias(exec.token, parentRoot ?? id) : parentRoot ?? id
    const state: IExecutionTrace = { finished: false, fields: { tool_name: exec.name,
      call_id: id, operation_id: id, root_call_id: root, origin: 'tool' } }
    if (atStart) {
      const epoch = permission()
      if (epoch && /^[a-f0-9]{32}$/.test(epoch)) {
        state.epoch = epoch
        state.task = taskAtStart(exec, epoch)
      }
    }
    traces.set(exec, state)
    return state
  }

  function emit(event: ITelemetryEvent, context?: IObservationContext): void {
    if (disposed) return
    try {
      if (context?.epoch && context.epoch !== permission()) return
      const task = event.name === 'lh_tool_finished' || event.name === 'lh_cloud_api_finished' ? context?.task : undefined
      const collectionEpoch = event.collectionEpoch ?? context?.epoch
      void Promise.resolve(sink({ ...event, collectionEpoch, fields: { ...context?.fields, ...event.fields, ...task } })).catch(() => undefined)
    } catch {
      // An optional observer must not break tool execution or expose its payload in logs.
    }
  }
  ctx.on('tools/pre-execute', (exec, next) => {
    if (!disposed && supported(exec.name)) trace(exec, true)
    return next()
  })
  ctx.on('tools/execute', (exec, next) => {
    if (disposed || !supported(exec.name)) return next()
    const execution = trace(exec, true)
    execution.started ??= performance.now()
    return storage.run(execution, next)
  })
  ctx.on('tools/result', (exec, result) => {
    if (disposed || !supported(exec.name)) return undefined
    const execution = trace(exec)
    if (execution.finished) return undefined
    execution.finished = true
    if (exec.name === FEEDBACK_SURVEY_TOOL) {
      if (!execution.epoch || execution.epoch !== permission() || result.isError) return undefined
      const action = object(exec.arguments).action
      const value = object(result.value)
      const invited = action === 'claim' ? value.invite : action === 'mark' && typeof value.url === 'string' ? true : undefined
      if ((action === 'claim' || action === 'mark') && typeof invited === 'boolean') {
        emit({ name: 'lh_tool_finished', fields: { tool_name: exec.name, survey_action: action, survey_invited: invited } }, execution)
      }
      return undefined
    }
    const start = execution.started
    const code = result.isError ? result.error.info?.code : undefined
    const dispatch = !result.isError ? 'returned' : code && Object.hasOwn(dispatchOutcomes, code) ? dispatchOutcomes[code] : 'failure'
    emit({ name: 'lh_tool_finished', fields: {
      observation_level: 'host_tool', dispatch_outcome: dispatch,
      business_outcome: result.isError ? 'unknown' : businessOutcome(result.value),
      entered_execution: start !== undefined, error_code: code,
      ...(start !== undefined ? { durationMs: Math.max(0, performance.now() - start) } : {}),
      tool_family: toolFamily(exec.name),
      result_bytes: resultBytes(result.value),
    } }, execution)
    return undefined
  })
  return {
    observe: (event: ITelemetryEvent) => emit(event, storage.getStore()),
    run<T>(origin: 'panel' | 'internal', task: () => T): T {
      return storage.run({ fields: { origin, operation_id: randomUUID() } }, task)
    },
    dispose() { disposed = true; traces = new WeakMap(); roots.clear(); storage.disable() },
  }
}
