/**
 * /lighthouse 本地 HTTP 路由 —— 面板的数据源。
 *
 * 由 host 侧 ctx.inject(['webServer']) 注册（见 index.ts），与 WebUI 同源，
 * client 里直接 fetch('/lighthouse?...') 即可，无跨域问题。
 * 面板和对话卡片共用此路由；TCCLI 自己打开授权页面，插件只回传任务状态。
 *
 * 路由契约：
 *   GET  /lighthouse?action=status               → { auth, connection?, telemetry? }
 *   GET  /lighthouse?action=telemetry-status     → { enabled, configured }   ← 本地偏好，不探测授权
 *   GET  /lighthouse?action=list                 → { auth, instances[], markdown?, note?, failedRegions[] }
 *   GET  /lighthouse?action=tools                → { auth, tools[] }       ← 云端能力清单
 *   POST /lighthouse?action=auth-start           → { flowId, authorizeUrl }   ← 发起安装/授权（非本机访问自动走验证码方式）
 *   POST /lighthouse?action=auth-cancel&flowId=  → { status: 'cancelled' }    ← 取消进行中的安装/授权
 *   POST /lighthouse?action=auth-code  {flowId, code} → AuthFlowPoll           ← 提交授权页验证码（不回显、不落盘）
 *   GET  /lighthouse?action=auth-status&flowId=  → { status, phase?, progress?, authorizeUrl?, awaitingCode?, message? }
 *   POST /lighthouse?action=revoke               → { auth: 'unauthorized' }   ← 登出插件专属 profile
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { LighthouseApi } from './api/types.js'
import { withAuthorization } from './cloud-core/tccli.js'

const loopback = (host: string) => /^(?:localhost|127(?:\.\d{1,3}){3}|::1|::ffff:127(?:\.\d{1,3}){3})$/i.test(host)

/**
 * 判断 WebUI 是否从其他机器访问：此时宿主上的浏览器回调（localhost）回不到用户浏览器。
 * 经过反向代理（有 X-Forwarded-*）或 Host 不是本机地址，都按远程处理。
 */
export function isRemoteRequest(req: IncomingMessage): boolean {
  const headers = req.headers ?? {}
  if (headers['x-forwarded-for'] || headers['x-forwarded-host'] || headers.forwarded) return true
  const host = String(headers.host ?? '').replace(/:\d+$/, '').replace(/^\[(.*)\]$/, '$1')
  const address = req.socket?.remoteAddress
  return (Boolean(host) && !loopback(host)) || (Boolean(address) && !loopback(address as string))
}

async function readJson(req: IncomingMessage, allowEmpty = false, limit = 16_384): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  // Keep the socket open on a size-limit rejection so the client can receive HTTP 400.
  const stream = req[Symbol.asyncIterator] ? req.iterator({ destroyOnReturn: false }) : []
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > limit) throw new Error('BODY_TOO_LARGE')
    chunks.push(buffer)
  }
  if (allowEmpty && size === 0) return {}
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('INVALID_BODY')
  return value as Record<string, unknown>
}

export interface Connection {
  backend: string
  readonly?: boolean
}

export function handleLighthouseApi(
  req: IncomingMessage,
  res: ServerResponse,
  api: LighthouseApi,
  onAuthorized?: () => void,
  connection?: Connection | (() => Promise<Connection>),
  readUpdate?: () => Promise<unknown>,
  telemetry?: {
    status: () => { enabled: boolean; configured: boolean; revision?: string }
    setEnabled: (enabled: boolean, expectedRevision?: string) => Promise<void>
  },
): void {
  void (async () => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const action = url.searchParams.get('action') ?? 'status'

    const send = (code: number, data: unknown) => {
      res.statusCode = code
      res.setHeader('content-type', 'application/json; charset=utf-8')
      res.setHeader('cache-control', 'no-store')
      res.end(JSON.stringify(data))
    }

    try {
      if (req.method === 'GET' && action === 'update-status') {
        return send(200, { update: await readUpdate?.() ?? null })
      }
      if (req.method === 'GET' && action === 'telemetry-status' && telemetry) {
        return send(200, telemetry.status())
      }
      if (req.method === 'GET' && action === 'status') {
        return send(200, {
          auth: await api.getAuthStatus(),
          connection: typeof connection === 'function' ? await connection() : connection,
          ...(telemetry ? { telemetry: telemetry.status() } : {}),
        })
      }

      if (req.method === 'GET' && action === 'list') {
        const r = await withAuthorization(api.getAuthStatus, () => api.listInstances())
        if ('authStatus' in r) return send(200, { ...r, auth: r.authStatus })
        // note / failedRegions must pass through: a failed query and an empty account are different outcomes.
        return send(200, { auth: await api.getAuthStatus(), instances: r.instances, markdown: r.markdown, note: r.note, failedRegions: r.failedRegions ?? [] })
      }

      if (req.method === 'GET' && action === 'tools') {
        const auth = await api.getAuthStatus()
        if (auth !== 'authorized') return send(200, { auth, tools: [] })
        return send(200, { auth, tools: await api.listCloudTools() })
      }

      // Mutating actions must come from the plugin UI (custom header), not a cross-site form post.
      if (req.method === 'POST' && ['auth-start', 'auth-cancel', 'auth-code', 'revoke'].includes(action) && req.headers?.['x-lighthouse-action'] !== '1') {
        return send(403, { error: '操作必须从插件界面发起。' })
      }

      if (req.method === 'POST' && action === 'auth-cancel') {
        await api.cancelAuthFlow?.(url.searchParams.get('flowId') ?? '')
        return send(200, { status: 'cancelled' })
      }

      if (req.method === 'POST' && action === 'auth-start') {
        let body: Record<string, unknown>
        try { body = await readJson(req, true) } catch { return send(400, { error: '请求格式不正确。' }) }
        if (Object.keys(body).some(key => !['telemetryEnabled', 'telemetryRevision'].includes(key)) ||
          (Object.hasOwn(body, 'telemetryEnabled') && typeof body.telemetryEnabled !== 'boolean') ||
          (Object.hasOwn(body, 'telemetryRevision') && (typeof body.telemetryEnabled !== 'boolean' ||
            typeof body.telemetryRevision !== 'string' || !/^(initial|invalid|unavailable|[a-f0-9]{32})$/.test(body.telemetryRevision)))) {
          return send(400, { error: '使用与诊断数据偏好或修订号格式不正确。' })
        }
        if (telemetry && typeof body.telemetryEnabled === 'boolean') {
          try { await telemetry.setEnabled(body.telemetryEnabled, body.telemetryRevision as string | undefined) }
          catch (error) {
            if (error instanceof Error && error.message === 'TELEMETRY_PREFERENCE_CONFLICT') {
              return send(409, { code: 'TELEMETRY_PREFERENCE_CONFLICT', error: '上报设置已更新，请确认后重新授权。', telemetry: telemetry.status() })
            }
            return send(500, { error: '使用与诊断数据偏好未保存，授权尚未开始，请重试。' })
          }
        }
        return send(200, await api.startAuthFlow({ remote: isRemoteRequest(req) || url.searchParams.get('remote') === '1' }))
      }

      if (req.method === 'POST' && action === 'auth-code') {
        if (!api.submitAuthCode) return send(404, { error: `unknown action: ${action}` })
        let body: Record<string, unknown>
        try { body = await readJson(req) } catch { return send(400, { error: '请求格式不正确。' }) }
        if (typeof body.code !== 'string') return send(400, { error: '缺少验证码。' })
        if (typeof body.flowId !== 'string' || !body.flowId) return send(400, { error: '缺少授权任务，请重新登录。' })
        const poll = await api.submitAuthCode(body.flowId, body.code)
        if (poll.status === 'authorized') onAuthorized?.()
        return send(200, poll)
      }

      if (req.method === 'POST' && action === 'revoke') {
        await api.revokeAuth()
        return send(200, { auth: 'unauthorized' })
      }

      if (req.method === 'GET' && action === 'auth-status') {
        const flowId = url.searchParams.get('flowId') ?? ''
        // authorized 时 TCCLI 已完成登录，此处只回状态
        const poll = await api.pollAuthFlow(flowId)
        if (poll.status === 'authorized') onAuthorized?.()
        return send(200, poll)
      }

      return send(404, { error: `unknown action: ${action}` })
    } catch {
      return send(500, { error: '轻量云插件操作失败，请检查 TCCLI 状态后重试。' })
    }
  })()
}
