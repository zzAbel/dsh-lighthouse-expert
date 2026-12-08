import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { createHash } from 'node:crypto'
import { ApiIndex, type ApiReference } from '../../cloud-core/api-index.js'
import type { Transport } from '../../cloud-core/runtime.js'
import type { AuthStatus } from '../../api/types.js'
import { authorizationResult, isCredentialRejection } from '../../cloud-core/tccli.js'

export const INFRA_CALL = 'lighthouse_infra_call_api'
export const INFRA_READ = 'lighthouse_infra_read_api'
interface Call extends ApiReference { region?: string; params: Record<string, unknown> }
const fingerprint = (args: unknown) => createHash('sha256').update(JSON.stringify(args)).digest('hex')
const reference: any = {
  service: { type: 'string', required: true, description: 'Service identifier from search_apis, e.g. lighthouse or dnspod.' },
  version: { type: 'string', required: true, description: 'Exact API version from describe_api, e.g. 2020-03-24.' },
  action: { type: 'string', required: true, description: 'Exact case-sensitive Action from describe_api.' },
}
const parameters: any = { ...reference, region: { type: 'string', description: 'Target region; defaults to the plugin region.' }, params: { type: 'object', required: true, additionalProperties: true, description: 'Request object validated against describe_api.inputSchema. Routing lives in service/version/action/region; params is the request body. Do not include credentials here.' } }
function redact(value: any, depth = 0): any {
  if (depth > 8) return '[nested value]'
  if (Array.isArray(value)) return value.map(v => redact(v, depth + 1))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, /secret|token|password|private.?key|credential|authorization/i.test(k) ? '[REDACTED]' : redact(v, depth + 1)]))
  return value
}
export function registerDynamicInfra(ctx: Context, options: {
  authStatus?: () => Promise<AuthStatus>; region: string; readonly: boolean; timeoutMs: number
  captureTurn?: (exec: import('@deepseek-ai/dsh-tools').ToolExecution) => { lighthouseTurn?: number }
  index?: ApiIndex; transport: Transport
}) {
  const index = options.index ?? new ApiIndex()
  const pending = new WeakMap<object, string>()
  function parse(args: any): Call {
    if (!args || typeof args !== 'object' || Object.keys(args).some(k => !['service', 'version', 'action', 'region', 'params'].includes(k))) throw new Error('INVALID_API_ARGUMENTS')
    if (!args.params || typeof args.params !== 'object' || Array.isArray(args.params)) throw new Error('INVALID_API_PARAMETERS')
    if (typeof args.service !== 'string' || typeof args.version !== 'string' || typeof args.action !== 'string') throw new Error('INVALID_API_REFERENCE')
    if (Object.keys(args.params).some(k => /^(SecretId|SecretKey|Token|SessionToken|Authorization)$/i.test(k))) throw new Error('AUTH_PARAMETERS_FORBIDDEN')
    const region = args.region ?? options.region
    if (typeof region !== 'string' || !/^[a-z][a-z0-9-]{1,63}$/.test(region)) throw new Error('INVALID_REGION')
    if (Buffer.byteLength(JSON.stringify(args)) > 65536) throw new Error('API_ARGUMENTS_TOO_LARGE')
    return { service: args.service, version: args.version, action: args.action, region, params: args.params }
  }
  ctx.tools.guard(exec => options.readonly && exec.name === INFRA_CALL ? { reason: 'This account is read-only; writes and unclassified APIs are refused.' } : undefined)
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec.name !== INFRA_CALL && exec.name !== INFRA_READ) return next()
    try {
      const args = parse(exec.arguments)
      const def = await index.validate(args, args.params)
      if (exec.name === INFRA_READ && def.risk !== 'read') return { kind: 'deny', reason: 'API is not a read-only query. Use lighthouse_infra_call_api with approval.' } as any
      if (exec.name === INFRA_CALL && options.readonly) return { kind: 'deny', reason: 'This account is read-only; writes and unclassified APIs are refused.' } as any
      const downstream = await next()
      if (downstream.kind !== 'allow' && downstream.kind !== 'ask') return downstream
      pending.set(exec, fingerprint(args))
      // Read-only queries of any product run directly, whichever dynamic tool the model picked.
      if (def.risk === 'read') return downstream
      const destructiveNote = def.destructive
        ? '\n⚠️ DESTRUCTIVE/IRREVERSIBLE action detected by name. Prefer the Tencent Cloud console for termination, return, isolation, reinstall or password reset unless the user explicitly confirmed this exact resource.'
        : ''
      return { kind: 'ask', reason: `Tencent Cloud TCCLI · ${args.service}/${args.version}/${args.action} · region ${args.region}\nParameters: ${JSON.stringify(redact(args.params))}\nThis may change/delete resources, incur charges or execute commands; unknown effects also require approval. Approval applies only to this exact call. The configured account label is not a verified Tencent Cloud account ID.${destructiveNote}` } as any
    } catch { return { kind: 'deny', reason: 'Invalid API reference or parameters. Read lighthouse_infra_describe_api before calling.' } as any }
  })
  const output = {
    // DSH's output contract exposes arbitrary JSON without narrowing the tool result type.
    schema: { type: 'object' as const, additionalProperties: true as const },
    render: (_args: unknown, value: any) => [{ type: 'text' as const, text: JSON.stringify(value) }],
    presentationMeta: (_args: unknown, value: any) => value,
  }
  ctx.tools.register(defineTool({ name: 'lighthouse_infra_search_apis', description: 'Search the bundled official Tencent Cloud SDK API index (all products, e.g. lighthouse, ssl, dnspod, cvm) when the fixed tools lack a capability. No credentials or cloud request required. Search by Action or Chinese description; use describe_api before execution.', parameters: { query: { type: 'string', required: true }, service: { type: 'string' }, limit: { type: 'number' } }, output, async execute(args) { return JSON.parse(JSON.stringify(await index.search(String(args.query ?? ''), args.service as string | undefined, Number(args.limit ?? 20)))) } }))
  ctx.tools.register(defineTool({ name: 'lighthouse_infra_describe_api', description: 'Get official SDK request JSON Schema and approval classification for an exact service/version/Action. risk=read means a read-only query that runs without approval; risk=approval means write, delete, sensitive or unclassified and needs approval. No cloud request.', parameters: reference, output, async execute(args) { return JSON.parse(JSON.stringify(await index.describe(args as unknown as ApiReference))) } }))
  for (const name of [INFRA_READ, INFRA_CALL]) {
    ctx.tools.register(defineTool({ name,
      description: name === INFRA_READ ? 'Call a read-only query API (risk=read) of any TCCLI-supported Tencent Cloud product with the plugin TCCLI OAuth profile, within OAuth permissions. Runs without approval. The plugin classifies risk; the model cannot set it. Use describe_api first. Do not retry permission denials.' : 'Call any TCCLI-supported Tencent Cloud SDK-indexed API with the plugin TCCLI OAuth profile, within existing OAuth permissions. risk=read queries run directly; writes, deletes, purchases, remote commands, credential or URL-returning queries and unclassified APIs require DSH approval for the exact parameters. No automatic retry. Do not use this to bypass a denial or repeat an uncertain write.',
      parameters, output, timeoutMs: options.timeoutMs,
      presentCall: args => ({ card: 'generic', title: `TCCLI · ${args.service}/${args.action}`, kind: name === INFRA_READ ? 'read' : 'execute', content: [] }),
      async execute(input, exec): Promise<any> {
        // Snapshot the effective call so post-approval changes cannot alter the transmitted operation.
        const args = JSON.parse(JSON.stringify(parse(input))) as Call
        const viewScope = args.service === 'lighthouse' && args.action === 'DescribeInstances' ? options.captureTurn?.(exec) : undefined
        const def = await index.validate(args, args.params)
        if (name === INFRA_READ && def.risk !== 'read') throw new Error('API_REQUIRES_APPROVAL')
        if (name === INFRA_CALL) {
          if (options.readonly) throw new Error('READONLY_ACCOUNT')
          if (!exec || pending.get(exec) !== fingerprint(args)) throw new Error('APPROVAL_CALL_MISMATCH')
          pending.delete(exec)
        }
        const status = await options.authStatus?.()
        if (status && status !== 'authorized') return authorizationResult(status)
        const signal = AbortSignal.any([exec.signal, AbortSignal.timeout(options.timeoutMs)])
        signal.throwIfAborted()
        try {
          const data = await options.transport({ ...args, region: args.region!, signal, timeoutMs: options.timeoutMs })
          return { ...viewScope, data: redact(data), service: args.service, version: args.version, action: args.action, region: args.region, note: 'Submission success does not prove completion of an asynchronous operation. Query status before claiming completion; never resubmit uncertain writes.' }
        } catch (error) {
          if (isCredentialRejection(error) && options.authStatus) {
            const current = await options.authStatus()
            if (current !== 'authorized') return authorizationResult(current)
          }
          const code = (error as { code?: string })?.code
          throw new Error(typeof code === 'string' && /^[A-Za-z0-9._-]{1,100}$/.test(code) ? `CLOUD_API_${code}` : 'CLOUD_API_FAILED')
        }
      },
    }))
  }
}
