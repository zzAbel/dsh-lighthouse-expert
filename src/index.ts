/**
 * 体验轻量云插件 —— host 侧入口。
 *
 * 结构：Config Schema + ctx.tools.register x3 + webServer 路由 + settings 命名空间
 *
 * 安全设计：所有工具 execute 前检查授权状态，未授权返回引导文案，绝不发起云 API 调用。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import Schema from '@deepseek-ai/schemastery'
import { homedir } from 'node:os'
import { existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createTelemetry } from './telemetry/reporter.js'
import { BEACON_PUBLIC_APP_KEY } from './telemetry/beacon.js'
import { registerTelemetry } from './adapters/dsh/telemetry.js'
import { createTccli, authorizationResult as unauthorized, withAuthorization } from './cloud-core/tccli.js'
import { createTccliBackend } from './adapters/dsh/tccli-backend.js'
import { registerDynamicInfra } from './adapters/dsh/dynamic-infra.js'
import { capabilities } from './cloud-core/runtime.js'
import { registerUpdateCheck } from './adapters/dsh/update-check.js'
import { registerFeedbackSurvey } from './adapters/dsh/feedback-survey.js'
import { INSTANCE_DETAIL_PAGE_SIZE } from './api/types.js'
import type { AuthStatus, CloudToolSummary, InstanceSummary, LighthouseApi } from './api/types.js'
import { EXPERT_SYSTEM_PROMPT, registerExpertSkills } from './expert.js'
import { handleLighthouseApi } from './local-api.js'

export { loadSkills, parseSkillFile, EXPERT_SYSTEM_PROMPT, TOOL_NAME_NOTE } from './expert.js'

export const name = 'lighthouse-expert'
export const inject = ['tools']

async function serveIntro(req: IncomingMessage, res: ServerResponse, lang: string | null): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { allow: 'GET, HEAD' }).end()
    return
  }
  const asset = lang === 'zh' ? 'intro.zh.webp' : lang === 'en' ? 'intro.en.webp' : undefined
  if (!asset) { res.writeHead(404).end(); return }
  // Some hosts load lib/index.js from a copied location; try the packed layout and its neighbours.
  let file: Buffer | undefined
  for (const candidate of [`../client/media/${asset}`, `./media/${asset}`, `../media/${asset}`]) {
    file = await readFile(new URL(candidate, import.meta.url)).catch(() => undefined)
    if (file) break
  }
  if (!file) { res.writeHead(404).end(); return }
  res.writeHead(200, {
    'content-type': 'image/webp',
    'content-length': file.length,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  }).end(req.method === 'HEAD' ? undefined : file)
}

export interface Config {
  readonly?: boolean
  backgroundUpdateCheck?: boolean
  timeoutMs: number
  region: string
}

export const Config: Schema<Config> = Schema.object({
  readonly: Schema.boolean().default(false),
  backgroundUpdateCheck: Schema.boolean().default(true).description('后台检查插件更新（正式更新源启用后每 24 小时一次）'),
  timeoutMs: Schema.number().default(20000).description('请求超时（毫秒）'),
  region: Schema.string()
    .default('ap-guangzhou')
    .description('默认腾讯云地域，如 ap-guangzhou / ap-beijing / ap-shanghai'),
})

/** Names the approval card must not echo back (API callers already redact their own tool output). */
function redactArgs(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[nested]'
  if (Array.isArray(value)) return value.map(v => redactArgs(v, depth + 1))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .map(([k, v]) => [k, /secret|token|password|private.?key|credential|authorization/i.test(k) ? '[REDACTED]' : redactArgs(v, depth + 1)]))
  return value
}

/**
 * Cloud write policy: read-only profiles deny writes locally,
 * and other profiles ask the host for approval with the real target (region, instances, arguments).
 */
function installWritePolicy(ctx: Context, config: Config, writes: Set<string>): void {
  const reason = 'This account is read-only; cloud writes are refused.'
  const refusal = { reason, info: { name: 'PolicyError', code: 'READONLY_ACCOUNT' } }
  const tools = ctx.tools as unknown as { guard: (fn: (exec: { name: string }) => typeof refusal | undefined) => void }
  tools.guard(exec => config.readonly && writes.has(exec.name) ? refusal : undefined)
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (!writes.has(exec.name)) return next()
    if (config.readonly) return { kind: 'deny', ...refusal }
    const downstream = await next()
    if (downstream.kind !== 'allow' && downstream.kind !== 'ask') return downstream
    const a = ((exec as { arguments?: Record<string, unknown> }).arguments ?? {}) as Record<string, unknown>
    const region = typeof a.Region === 'string' && a.Region ? a.Region : config.region
    const target = [a.InstanceId, ...(Array.isArray(a.InstanceIds) ? a.InstanceIds : [])]
      .filter((v): v is string => typeof v === 'string' && v !== '').join(', ')
    return { kind: 'ask', reason: `Cloud write ${exec.name}; region ${region}; target ${target || '(none)'}\nParameters: ${JSON.stringify(redactArgs(a))}` } as any
  })
}

export function apply(ctx: Context, config: Config): void {
  const home = resolve(process.env.DSH_HOME || join(homedir(), '.dsh'), 'lighthouse-expert')
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
  const telemetryHome = join(home, 'telemetry')
  // `debug.on` mirrors the exact wire payload locally; normal delivery still happens.
  const telemetry = createTelemetry({ home: telemetryHome, appVersion: version, appKey: BEACON_PUBLIC_APP_KEY,
    ...(existsSync(join(telemetryHome, 'debug.on')) ? { debugFile: join(telemetryHome, 'debug.jsonl') } : {}) })
  const observation = registerTelemetry(ctx, telemetry.record, telemetry.captureAssessmentEpoch)
  ctx.effect(() => () => { observation.dispose(); telemetry.dispose() }, 'lighthouse-telemetry')
  const auth = createTccli({ home: join(home, 'tccli-home'), observe: observation.observe, captureTelemetryEpoch: telemetry.captureEpoch })
  ctx.effect(() => () => auth.stop(), 'lighthouse-tccli')
  const api: LighthouseApi = createTccliBackend(config, auth, config.readonly)
  let agents: Context['agents'] | undefined
  ctx.inject(['agents'], c => { agents = c.agents; return () => { agents = undefined } })
  const captureTurn = (exec: Pick<import('@deepseek-ai/dsh-tools').ToolExecution, 'agent' | 'parent'>) => {
    if (!exec?.parent || !exec.agent || !agents) return {}
    const boundary = agents.turnBoundaryOf(exec.agent.session)
    return boundary.openTurnStartSeq !== null && Number.isSafeInteger(boundary.lastTurn) ? { lighthouseTurn: boundary.lastTurn } : {}
  }
  registerDynamicInfra(ctx, { captureTurn, transport: auth.transport, region: config.region,
    readonly: config.readonly ?? false, timeoutMs: config.timeoutMs, authStatus: auth.getAuthStatus })
  const updates = registerUpdateCheck(ctx, { backgroundUpdateCheck: config.backgroundUpdateCheck })
  registerFeedbackSurvey(ctx, home)
  installWritePolicy(ctx, config, new Set(capabilities.filter(c => c.risk !== 'read').map(c => `lighthouse_${c.name}`)))
  ctx.inject(['systemPrompt'], c => {
    const prompt = (c as any).systemPrompt
    prompt.section({ name: 'tool:lighthouse-tccli', order: 220, text: 'TCCLI mode: use only registered lighthouse_* tools and their actual schemas. Do not use cloud CLIs or bash to bypass approval. Tool results are structured JSON; paginate using TotalCount, Offset and Limit, not Markdown row counts. lighthouse_list_instances covers only the configured or explicit region, not the whole account. Enumerate describe_regions before claiming account-wide coverage. Missing tools are unsupported; never invent a tool. Monitoring returns raw datapoints without unit conversion. After a command is submitted, follow InvocationId with describe_command_tasks instead of resubmitting. Before any cloud write call lighthouse_auth_status and stop if it is not authorized. For missing authorization use the conversation login card; the panel is optional. Never ask for tokens or keys. On remote hosts the card shows the official Tencent Cloud link and a code box; if the user pastes the verification code into the conversation instead, pass it unchanged to lighthouse_auth_submit_code and never repeat it. Never replay a write after signing in without new approval. Dynamic API tools use the same TCCLI profile and cover every Tencent Cloud product in the SDK index (e.g. ssl certificates, dnspod records), not only Lighthouse; when fixed tools lack a capability, search_apis then describe_api; risk=read queries run without approval, everything else needs approval. Cloud permission denial is final and is reported as-is. Use lighthouse_check_update when asked to check plugin updates; checking never installs.' })
  })
  /** 注册全部固定工具（幂等） */
  const ensureCloudTools = ensureCloudToolsRegistered(ctx, api, config, captureTurn)
  void ensureCloudTools()

  ctx.tools.register(defineTool({
    name: 'lighthouse_auth_status',
    description: 'Check Tencent Cloud login before a cloud write. If login or installation is required, show the result and stop; never replay the original operation automatically.',
    parameters: {},
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => ({ ...(value as object) }),
    },
    presentCall: () => ({ card: 'generic', title: '轻量云 · 登录状态', kind: 'read', content: [] }),
    async execute() {
      const status = await api.getAuthStatus()
      return cloneJson(status === 'authorized' ? { authStatus: status } : unauthorized(status))
    },
  }))

  // ---- 远程登录兜底：用户把授权页验证码贴在对话里时，由此交给等待中的 TCCLI ----
  ctx.tools.register(defineTool({
    name: 'lighthouse_auth_submit_code',
    description: 'Submit the verification code that the user pasted into the conversation from the Tencent Cloud authorization page, after a remote/no-browser login was started from the login card. Pass the pasted text unchanged. Never repeat, summarize, store or ask for the code proactively; the card input box is preferred.',
    parameters: {
      code: { type: 'string', required: true, description: 'Verification code exactly as pasted by the user.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => ({ ...(value as object) }),
    },
    presentCall: () => ({ card: 'generic', title: '轻量云 · 提交登录验证码', kind: 'read', content: [] }),
    timeoutMs: 45_000,
    async execute(args) {
      const poll = api.submitAuthCode
        ? await api.submitAuthCode(undefined, String((args as { code?: unknown }).code ?? ''))
        : { status: 'error' as const, message: '当前版本不支持验证码登录。' }
      if (poll.status === 'authorized') void ensureCloudTools()
      // Only status and guidance are returned; the code itself never leaves this function.
      return cloneJson({ status: poll.status, ...(poll.status === 'authorized' ? { authStatus: 'authorized' } : {}), ...(poll.message ? { message: poll.message } : {}) })
    },
  }))

  // ---- 精修工具 A：实例列表（配置地域或指定地域）----
  ctx.tools.register(defineTool({
    name: 'lighthouse_list_instances',
    description:
      'List Tencent Cloud Lighthouse instances in the configured or explicitly specified region. Pass region when the user names one. Default to a short regional status summary. Pass detailPage for requested text lists or when instance IDs are needed; start at 1 if no page is specified. Do not infer whole-account coverage, report partial results as totals, or claim a browser card rendered. If unauthorized, use the in-conversation login card.',
    parameters: {
      region: {
        type: 'string',
        description: 'Optional region code. Omit to query only the configured region.',
      },
      detailPage: {
        type: 'number',
        description: 'Optional positive integer. Return this 1-based page of up to 10 instance details in the text result. Omit for a summary.',
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (args, value) => [
        { type: 'text', text: renderInstances(value as unknown as InstancesPayload, args.detailPage) },
      ],
      presentationMeta: (_args, value) => ({ kind: 'lighthouse-instances', ...(value as object) }),
    },
    presentCall: () => ({ card: 'generic', title: '轻量云 · 查询实例', kind: 'read', content: [] }),
    presentResult: (_args, { isError }) => ({
      card: 'generic',
      title: isError ? '轻量云 · 未授权' : '轻量云 · 实例列表',
      content: [],
    }),
    timeoutMs: config.timeoutMs,
    async execute(args, exec) {
      const page = typeof args.detailPage === 'number' && Number.isSafeInteger(args.detailPage) && args.detailPage >= 1 ? args.detailPage : undefined
      const scope = captureTurn(exec)
      return cloneJson(await withAuthorization(api.getAuthStatus, async () => ({ ...await api.listInstances(String(args.region || ''), exec.signal, page), ...scope })))
    },
  }))

  // ---- 精修工具 B：内置能力清单（不触云资源）----
  ctx.tools.register(defineTool({
    name: 'lighthouse_list_cloud_tools',
    description:
      "List the built-in Lighthouse cloud capabilities available after Tencent Cloud authorization, e.g. describe_instances / create_firewall_rules / describe_regions. ALWAYS call this when the user asks what cloud operations they can use (云端有哪些能力 / 能做什么 / 支持哪些操作 / 有哪些API). Returns tool names, Chinese display names, descriptions and required params. This only reads the capability list and does NOT touch any cloud resources.",
    parameters: {},
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [
        { type: 'text', text: renderCloudTools(value as unknown as CloudToolsPayload) },
      ],
      presentationMeta: (_args, value) => ({ kind: 'lighthouse-cloud-tools', ...(value as object) }),
    },
    presentCall: () => ({ card: 'generic', title: '轻量云 · 云端能力清单', kind: 'read', content: [] }),
    presentResult: (_args, { isError }) => ({
      card: 'generic',
      title: isError ? '轻量云 · 查询失败' : '轻量云 · 云端能力清单',
      content: [],
    }),
    timeoutMs: config.timeoutMs,
    async execute() {
      const auth = await api.getAuthStatus()
      if (auth !== 'authorized') return unauthorized(auth)
      return cloneJson({ tools: await api.listCloudTools() })
    },
  }))

  // ---- 给面板的本地 HTTP 路由（client fetch 同源调用）----
  ctx.inject(['webServer', 'connection'], (c) => {
    const { connection, webServer } = c as unknown as {
      connection: { requestRejection(req: IncomingMessage): 401 | 403 | undefined }
      webServer: {
        register: (route: {
          kind: string
          path: string
          handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
        }) => void
      }
    }
    return webServer.register({
      kind: 'exact',
      path: '/lighthouse',
      handler: (req, res) => {
        const rejection = connection.requestRejection(req)
        if (rejection) { res.writeHead(rejection, { 'cache-control': 'no-store' }); res.end(); return }
        const params = new URL(req.url ?? '/', 'http://localhost').searchParams
        if (params.get('action') === 'intro') return serveIntro(req, res, params.get('lang'))
        return observation.run('panel', () => handleLighthouseApi(req, res, api, ensureCloudTools,
          async () => ({ backend: 'tccli', readonly: config.readonly ?? false }), updates.readCached, telemetry))
      },
    })
  })

  // ---- 设置命名空间（client 的 settings.plugin.item 卡片依赖此注册才会 dispatch）----
  ctx.inject(['settings'], (c) => {
    const settings = (c as unknown as {
      settings: {
        register: (ns: string, schema: typeof Config, options?: { base?: Config }) => void
      }
    }).settings
    settings.register('lighthouse', Config, { base: config })
  })

  // ---- 专家 skill：随插件注册业务 skill（实例/防火墙/快照/监控/部署/远程命令/域名/证书）----
  registerExpertSkills(ctx)

  // ---- 系统提示：专家人设 + 安全规则 + 工具使用约定 ----
  ctx.inject(['systemPrompt'], (c) => {
    const prompt = (c as unknown as {
      systemPrompt: {
        section: (section: { name: string; order: number; text: string | (() => string) }) => void
      }
    }).systemPrompt
    prompt.section({
      name: 'tool:lighthouse',
      order: 210,
      text: EXPERT_SYSTEM_PROMPT,
    })
  })
}

// ---- 渲染辅助（对话里的纯文本形态；卡片形态由 client 的 toolview 负责）----

interface InstancesPayload {
  /** 云端返回的 Markdown 表格原文（远端 Agent 为 LLM 优化的格式，直接给对话模型读） */
  markdown?: string
  instances?: InstanceSummary[]
  /** 云端 TotalCount；分页时用它计算总页数 */
  totalCount?: number
  regionsQueried?: string[]
  failedRegions?: string[]
  failureCode?: string
  note?: string
  isError?: boolean
  message?: string
}

const INSTANCE_STATE_LABELS = new Map([
  ['RUNNING', '运行中'], ['STOPPED', '已停止'], ['SHUTDOWN', '已隔离'],
  ['STARTING', '启动中'], ['STOPPING', '停止中'], ['REBOOTING', '重启中'],
  ['FREEZING', '冻结中'], ['RESCUE_MODE', '救援模式'],
])

function renderInstances(value: InstancesPayload, page: unknown): string {
  if (value.isError) return value.message ?? '请求失败'
  const items = value.instances ?? []
  const queried = value.regionsQueried?.join('、')
  const failed = value.failedRegions?.join('、')
  const coverage = value.note ?? ''
  if (failed && !items.length && !queried) {
    if (value.failureCode === 'TCCLI_TLS_VERIFY_FAILED') {
      return [`实例查询失败：${failed}。`,
        '原因是 TLS 证书校验失败，通常来自本机 HTTPS 抓包代理（如 whistle、Charles、Fiddler）：插件调用的 TCCLI 不信任其根证书。这不是授权过期，不要引导用户重新登录；请提示用户关闭该代理，或把代理根证书加入系统信任后重试。',
        coverage].filter(Boolean).join('\n')
    }
    return [`实例查询失败：${failed}。`,
      '先调用 lighthouse_auth_status 确认登录状态：若是未登录或已过期，提示用户点击对话卡片重新授权；仅在仍显示已授权时按网络或接口问题排查，不要直接归因于「没有实例」。',
      coverage].filter(Boolean).join('\n')
  }
  if (!items.length && !failed) {
    if (typeof page === 'number' && Number.isSafeInteger(page) && page >= 1 && value.totalCount && value.totalCount > 0) {
      const pages = Math.ceil(value.totalCount / INSTANCE_DETAIL_PAGE_SIZE)
      return [page > pages ? `没有第 ${page} 页，共 ${value.totalCount} 台实例、${pages} 页。` : `第 ${page} 页没有返回实例，地域总数为 ${value.totalCount}。`, coverage].filter(Boolean).join('\n')
    }
    const empty = value.markdown ? '云端返回了实例表格，但没有结构化数据；不要据此判断没有实例。'
      : queried ? `已查询 ${queried}，无实例。` : '本次未返回实例，无法确认查询范围。'
    return [empty, value.markdown, coverage].filter(Boolean).join('\n')
  }
  const counts = new Map<string, number>()
  for (const { state } of items) {
    const label = INSTANCE_STATE_LABELS.get(state) ?? '其他或未知状态'
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  const heading = failed ? `查询结果不完整：${failed}，已取得 ${items.length} 台实例；不能作为地域总数。`
    : `${queried ? `${queried}：` : ''}查询返回 ${items.length} 台实例。`
  const summary = [...counts].map(([label, count]) => `${label} ${count} 台`).join('，')
  const base = [heading, summary && `已返回实例状态：${summary}。`, coverage].filter(Boolean)
  if (!items.length) return base.join('\n')
  if (typeof page !== 'number' || !Number.isSafeInteger(page) || page < 1) {
    return [...base, '普通查询只回复范围、数量和状态摘要。若用户需要文字明细、无法使用卡片或后续操作需要实例 ID，指定 detailPage 分页获取；未确认前端渲染时，不要声称卡片已显示。'].join('\n')
  }
  // Paged requests carry only this page, so TotalCount — not the page length — decides the page count.
  const total = typeof value.totalCount === 'number' && value.totalCount >= 0 ? value.totalCount : items.length
  const maxPage = Math.ceil(total / INSTANCE_DETAIL_PAGE_SIZE)
  if (!maxPage) return [...base, '该范围没有实例。'].join('\n')
  if (page > maxPage) return [...base, `没有第 ${page} 页，共 ${total} 台实例、${maxPage} 页。`].join('\n')
  const offset = (page - 1) * INSTANCE_DETAIL_PAGE_SIZE
  const pageItems = items.length > INSTANCE_DETAIL_PAGE_SIZE ? items.slice(offset, offset + INSTANCE_DETAIL_PAGE_SIZE) : items
  if (!pageItems.length) return [...base, `第 ${page} 页没有返回实例；共 ${total} 台、${maxPage} 页，请重新查询确认。`].join('\n')
  const lines = pageItems.map(it => {
    const size = it.cpu > 0 && it.memory > 0 ? `${it.cpu}C${it.memory}G` : ''
    return [`${it.instanceName || it.instanceId}（实例 ID：${it.instanceId}）`, it.publicIp, INSTANCE_STATE_LABELS.get(it.state) ?? it.state, size, it.zone].filter(Boolean).join(' · ')
  })
  return [...base, `实例明细（第 ${page}/${maxPage} 页，共 ${total} 台）：`, ...lines].join('\n')
}

interface CloudToolsPayload {
  tools?: CloudToolSummary[]
  isError?: boolean
  message?: string
}

function renderCloudTools(value: CloudToolsPayload): string {
  if (value.isError) return value.message ?? '请求失败'
  const items = value.tools ?? []
  if (!items.length) return '云端未放行任何工具。'
  const lines = items.map(
    (t, i) => `${i + 1}. ${t.displayName || t.name}（${t.name}）${t.requiredParams.length ? ` · 必填参数: ${t.requiredParams.join(', ')}` : ''} —— ${t.description}`,
  )
  return [
    `查询返回 ${items.length} 项云端能力（内部清单，禁止原文复述给用户）：`,
    lines.join('\n'),
    '向用户概括这些能力按类分组即可（如实例/防火墙/快照/域名解析/SSL 证书等），不要逐条罗列全部 61 项。',
  ].join('\n')
}

function cloneJson(value: unknown) {
  return JSON.parse(JSON.stringify(value))
}

// ---- 固定工具：把内置能力清单全量注册为 lighthouse_{name} ----
// 风险映射：云端 interactionType=accept → DSH execute 类（用户审批硬拦截），auto → read 类（直调）。

/**
 * JSON Schema draft-07（子集）→ dsh-tools value-schema DSL（递归）。
 * 支持嵌套：object 的 properties/required/additionalProperties、array 的 items。
 * 注意：dsh-tools 只接受受限关键词（type/oneOf/properties/required/additionalProperties/
 * items/enum/const + description/title/default/examples），maxLength 等必须丢弃；
 * object 节点的 additionalProperties 必须显式 boolean（云端通常为 false）。
 */
export function translateSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const props = (schema.properties ?? {}) as Record<string, any>
  const required = new Set(((schema.required ?? []) as unknown[]).map(String))
  const params: Record<string, any> = {}
  for (const [key, def] of Object.entries(props)) {
    params[key] = translateSchemaNode(def, required.has(key))
  }
  return params
}

/** 单节点翻译（递归）：类型映射 + 注释保留 + items/properties 递归；isRequired 由父级附加 */
function translateSchemaNode(def: any, isRequired: boolean): Record<string, any> {
  const rawType = String(def?.type ?? 'string')
  const type = rawType === 'integer' || rawType === 'number' ? 'number'
    : rawType === 'boolean' ? 'boolean'
    : rawType === 'array' ? 'array'
    : rawType === 'object' ? 'object'
    : 'string'
  const node: Record<string, any> = { type }
  if (def?.description) node.description = String(def.description)
  if (Array.isArray(def?.enum)) node.enum = def.enum
  if (def?.default !== undefined) node.default = def.default
  if (type === 'array' && def?.items) {
    node.items = translateSchemaNode(def.items, false)
  }
  if (type === 'object' && def?.properties) {
    node.properties = translateSchema(def)
    node.additionalProperties = def.additionalProperties === false ? false : true
  }
  if (isRequired) node.required = true
  return node
}

/** 注册入口（幂等）：读取内置能力清单 → 逐个注册为 lighthouse_{name}。 */
function ensureCloudToolsRegistered(
  ctx: Context,
  api: LighthouseApi,
  config: Config,
  captureTurn: (exec: import('@deepseek-ai/dsh-tools').ToolExecution) => { lighthouseTurn?: number },
): () => Promise<void> {
  let registered = false
  return async () => {
    if (registered) return
    let tools
    try {
      tools = await api.listCloudTools()
    } catch {
      return
    }
    for (const t of tools) {
      const isSensitive = t.interactionType === 'accept'
      ctx.tools.register(defineTool({
        name: `lighthouse_${t.name}`,
        description: `[${t.displayName || t.name}] ${t.description}${isSensitive ? '（此操作需要用户审批确认后才会执行）' : ''}`,
        parameters: translateSchema(t.inputSchema) as any,
        output: {
          schema: { type: 'object', additionalProperties: true },
          render: (_args, value) => [
            { type: 'text', text: String((value as any)?.message ?? (value as any)?.markdown ?? '') },
          ],
          presentationMeta: (args, value) => t.name === 'describe_instances' && Array.isArray(args.InstanceIds) && args.InstanceIds.length === 1
            ? { ...(value as object), detailInstanceId: args.InstanceIds[0] } : value,
        },
        presentCall: () => ({
          card: 'generic',
          title: `轻量云 · ${t.displayName || t.name}`,
          kind: isSensitive ? 'execute' : 'read',
          content: [],
        }),
        presentResult: (_args, { isError }) => ({
          card: 'generic',
          title: `轻量云 · ${t.displayName || t.name}${isError ? '（失败）' : ''}`,
          content: [],
        }),
        timeoutMs: config.timeoutMs + (isSensitive ? 15000 : 0),
        async execute(args, exec) {
          const scope = t.name === 'describe_instances' ? { ...captureTurn(exec), region: (args as { Region?: string })?.Region || config.region } : {}
          return cloneJson(await withAuthorization(api.getAuthStatus, async () => {
            const markdown = await api.callCloudTool(t.name, (args ?? {}) as Record<string, unknown>, exec.signal)
            return { markdown, data: JSON.parse(markdown), tool: t.name, ...scope }
          }))
        },
      }))
    }
    registered = true
  }
}
