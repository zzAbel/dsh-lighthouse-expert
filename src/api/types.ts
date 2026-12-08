/**
 * LighthouseApi —— 后端能力抽象层。
 *
 * host 侧（tools / local-api）只依赖这个接口；实现为 adapters/dsh/tccli-backend.ts
 * （授权与云 API 调用都由插件专属 profile 的 TCCLI 完成，见 cloud-core/tccli.ts）。
 *
 * 授权采用轮询模式：对话卡片或面板发起后，插件按需安装 TCCLI，再由 TCCLI 打开腾讯云授权页；
 * 插件只回传任务状态，不读取凭据内容。
 */

export type AuthStatus = 'authorized' | 'unauthorized' | 'expired' | 'cli_missing' | 'cli_outdated' | 'cli_unavailable'

/** 实例状态（云端可能返回 SHUTDOWN/FREEZING/RESCUE_MODE 等扩展态，此处不穷举） */
export type InstanceState = 'RUNNING' | 'STOPPED' | 'STARTING' | 'STOPPING' | 'REBOOTING' | (string & {})

export interface InstanceSummary {
  instanceId: string
  instanceName: string
  publicIp: string
  privateIp: string
  zone: string
  state: InstanceState
  cpu: number
  memory: number
  createdAt: string
}

/** 发起授权的结果。authorizeUrl 为 null 时面板跳过跳转直接轮询 */
export interface AuthFlowStart {
  flowId: string
  authorizeUrl: string | null
}

/** 安装进度（只含步骤、来源主机名和已下载字节，不含任何凭据） */
export interface InstallProgressInfo {
  step: 'probe' | 'python' | 'pip' | 'packages' | 'verify'
  source?: string
  bytes?: number
}

/** 轮询授权状态。authorized 时 TCCLI 已完成登录，面板只需刷新自身 */
export interface AuthFlowPoll {
  status: 'pending' | 'authorized' | 'error' | 'cancelled' | 'timeout'
  phase?: 'installing' | 'authorizing'
  progress?: InstallProgressInfo
  /** 官方授权页链接（仅 cloud.tencent.com/open/authorize），就绪后返回 */
  authorizeUrl?: string
  /** 远程/无浏览器模式：需要用户把授权页显示的验证码填回 */
  awaitingCode?: boolean
  message?: string
}

/** 发起授权的选项 */
export interface AuthFlowOptions {
  /** 用户浏览器与 DSH 宿主不在同一台机器（本地回调不可达），改用验证码方式 */
  remote?: boolean
}

/** 插件运行配置（与 index.ts 的 Config 字段对齐，避免循环依赖） */
export interface PluginConfig {
  timeoutMs: number
  /** 默认腾讯云地域，如 ap-guangzhou / ap-beijing */
  region: string
}

/** 内置能力摘要 */
export interface CloudToolSummary {
  name: string
  displayName: string
  description: string
  requiredParams: string[]
  /** 云端风险标记：accept=需用户确认；auto=可自动执行 */
  interactionType: 'auto' | 'accept' | string
  /** JSON Schema draft-07 参数定义（动态注册时翻译为 DSH 参数格式） */
  inputSchema: Record<string, unknown>
}

/** 明细页大小；分页请求直接以它作为云端 Limit，避免每次拉全量 */
export const INSTANCE_DETAIL_PAGE_SIZE = 10

/** 实例查询结果 */
export interface InstanceListResult {
  /** 可读文本（可为空） */
  markdown: string
  /** 结构化实例（供面板卡片渲染）；分页请求时只含当前页 */
  instances: InstanceSummary[]
  /** 云端 TotalCount；分页时必须用它算总页数，不能用本页条数 */
  totalCount?: number
  /** 本次实际查询的地域列表 */
  regionsQueried: string[]
  /** 查询失败或结果不完整的地域；非空时调用方不得把结果当成「账号没有实例」 */
  failedRegions?: string[]
  /** 最近一次失败的本地错误码（如 TCCLI_TLS_VERIFY_FAILED），用于区分授权、证书与网络问题 */
  failureCode?: string
  /** 给 LLM 的覆盖范围提示 */
  note?: string
}

export interface LighthouseApi {
  /** 查询授权状态（续期由 TCCLI 在调用时负责） */
  getAuthStatus(): Promise<AuthStatus>
  /** 发起授权流：本地由 TCCLI 打开浏览器；远程/无浏览器时走验证码方式 */
  startAuthFlow(options?: AuthFlowOptions): Promise<AuthFlowStart>
  /** 把授权页显示的验证码交给等待中的 TCCLI；不存储、不回显 */
  submitAuthCode?(flowId: string | undefined, code: string): Promise<AuthFlowPoll>
  /** 轮询授权流；仅返回任务状态 */
  pollAuthFlow(flowId: string): Promise<AuthFlowPoll>
  /** 取消授权：由 TCCLI 登出插件专属 profile */
  revokeAuth(): Promise<void>
  /** 取消进行中的安装或授权任务 */
  cancelAuthFlow?(flowId: string): Promise<void>
  /**
   * 查询实例；不传地域时查配置地域，传入则查指定地域。
   * 传 page（1 起）时按 INSTANCE_DETAIL_PAGE_SIZE 直接向云端分页，只返回该页。
   */
  listInstances(region?: string, signal?: AbortSignal, page?: number): Promise<InstanceListResult>
  /** 内置能力清单，给用户展示可用能力 */
  listCloudTools(): Promise<CloudToolSummary[]>
  /** 固定工具调用：返回结构化结果的 JSON 文本 */
  callCloudTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<string>
}
