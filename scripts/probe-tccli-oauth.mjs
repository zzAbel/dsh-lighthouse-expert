import assert from 'node:assert/strict'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { CommonClient } from 'tencentcloud-sdk-nodejs/tencentcloud/common/common_client.js'

const state = randomBytes(32).toString('hex')
const status = { phase: 'waiting_for_authorization', steps: [], credentialsPersisted: false }
let consumed = false
let port

function record(step, details = {}) {
  const entry = { step, at: new Date().toISOString(), ...details }
  status.steps.push(entry)
  console.log(JSON.stringify(entry))
}

function failure(code) {
  return Object.assign(new Error(code), { code })
}

function requireString(value) {
  if (typeof value !== 'string' || !value || value.length > 16384) throw failure('INVALID_AUTH_RESPONSE')
  return value
}

function requireExpiry(value) {
  const expiry = Number(value)
  if (!Number.isFinite(expiry) || expiry <= Date.now() / 1000) throw failure('EXPIRED_AUTH_RESPONSE')
  return expiry
}

function safeError(error) {
  const code = error?.code
  return typeof code === 'string' && /^[A-Za-z0-9._-]{1,100}$/.test(code) ? code : 'PROBE_FAILED'
}

async function postOAuth(path, body) {
  const response = await fetch(`https://cli.cloud.tencent.com/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ TraceId: randomUUID(), ...body }),
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
  })
  if (!response.ok) throw failure(`OAUTH_HTTP_${response.status}`)
  const data = await response.json()
  if (data.Error) throw failure(`OAUTH_${path.toUpperCase()}_REJECTED`)
  return data
}

async function exchange(accessToken, site) {
  const data = await postOAuth('get_temp_cred', { AccessToken: accessToken, Site: site })
  return {
    secretId: requireString(data.SecretId),
    secretKey: requireString(data.SecretKey),
    token: requireString(data.Token),
    expiresAt: requireExpiry(data.ExpiresAt),
  }
}

async function describeRegions(credential) {
  const client = new CommonClient('lighthouse.tencentcloudapi.com', '2020-03-24', {
    credential: { secretId: credential.secretId, secretKey: credential.secretKey, token: credential.token },
    region: 'ap-guangzhou',
    profile: { signMethod: 'TC3-HMAC-SHA256', httpProfile: { reqTimeout: 20 } },
  })
  const response = await client.request('DescribeRegions', {}, { signal: AbortSignal.timeout(25000) })
  assert.ok(Array.isArray(response.RegionSet), 'MISSING_REGION_SET')
  return { regionCount: response.RegionSet.length, hasRequestId: typeof response.RequestId === 'string' }
}

async function probe(token) {
  status.phase = 'testing'
  let credential
  let refreshed
  try {
    record('oauth_callback_validated', { site: token.site })
    credential = await exchange(token.accessToken, token.site)
    record('temporary_credential_obtained', { expiresAt: new Date(credential.expiresAt * 1000).toISOString() })
    record('cloud_api_before_refresh', await describeRegions(credential))
    refreshed = await postOAuth('refresh_user_token', {
      RefreshToken: token.refreshToken,
      OpenId: token.openId,
      Site: token.site,
    })
    token.accessToken = requireString(refreshed.AccessToken)
    token.expiresAt = requireExpiry(refreshed.ExpiresAt)
    if (refreshed.RefreshToken) token.refreshToken = requireString(refreshed.RefreshToken)
    record('oauth_refresh_succeeded', { expiresAt: new Date(token.expiresAt * 1000).toISOString(), forcedBeforeExpiry: true })
    credential = await exchange(token.accessToken, token.site)
    record('temporary_credential_reobtained', { expiresAt: new Date(credential.expiresAt * 1000).toISOString() })
    record('cloud_api_after_refresh', await describeRegions(credential))
    status.phase = 'passed'
    record('probe_passed', { credentialsPersisted: false, cloudAction: 'DescribeRegions', expiryRolloverTested: false })
  } catch (error) {
    status.phase = 'failed'
    record('probe_failed', { code: safeError(error) })
  } finally {
    token = null
    credential = null
    refreshed = null
    setTimeout(() => server.close(() => process.exit(status.phase === 'passed' ? 0 : 1)), 60000).unref()
  }
}

function text(response, httpStatus, body) {
  response.writeHead(httpStatus, { 'Content-Type': 'text/plain; charset=utf-8' })
  response.end(body)
}

const server = createServer({ maxHeaderSize: 32768 }, (request, response) => {
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('Referrer-Policy', 'no-referrer')
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'")
  if (![ `localhost:${port}`, `127.0.0.1:${port}` ].includes(request.headers.host)) return text(response, 403, 'Forbidden')
  if (request.method !== 'GET') return text(response, 405, 'Method not allowed')
  let url
  try {
    url = new URL(request.url, `http://localhost:${port}`)
  } catch {
    return text(response, 400, 'Invalid request')
  }
  if (url.pathname === '/status') {
    response.writeHead(200, { 'Content-Type': 'application/json' })
    return response.end(JSON.stringify(status))
  }
  if (url.pathname === '/start' && !consumed) {
    const redirect = new URL('https://cli.cloud.tencent.com/oauth')
    redirect.search = new URLSearchParams({ redirect_url: `http://localhost:${port}/`, lang: 'zh-CN', site: 'cn' })
    const authorize = new URL('https://cloud.tencent.com/open/authorize')
    authorize.search = new URLSearchParams({ scope: 'login', app_id: '100038427476', redirect_url: redirect.href, state })
    response.writeHead(302, { Location: authorize.href })
    return response.end()
  }
  if (url.pathname !== '/') return text(response, 404, 'Not found')
  if (url.searchParams.has('access_token') || url.searchParams.has('state')) {
    const suppliedState = url.searchParams.get('state') ?? ''
    if (consumed || Buffer.byteLength(suppliedState) !== Buffer.byteLength(state)
      || !timingSafeEqual(Buffer.from(suppliedState), Buffer.from(state))) {
      return text(response, 400, 'Invalid or consumed authorization state')
    }
    let token
    try {
      token = {
        openId: requireString(url.searchParams.get('open_id')),
        accessToken: requireString(url.searchParams.get('access_token')),
        refreshToken: requireString(url.searchParams.get('refresh_token')),
        expiresAt: requireExpiry(url.searchParams.get('expires_at')),
        site: requireString(url.searchParams.get('site')),
      }
      if (token.site !== 'cn') throw failure('UNEXPECTED_SITE')
    } catch {
      return text(response, 400, 'Invalid authorization response')
    }
    consumed = true
    response.writeHead(303, { Location: '/' })
    response.end()
    void probe(token)
    return
  }
  text(response, 200, `腾讯云 OAuth 只读验证\n\n当前状态：${status.phase}\n凭据仅在内存中处理，不写入磁盘，不输出到日志。\n将执行 Lighthouse DescribeRegions，并主动刷新 OAuth token 后再次查询。\n测试完成后进程自动退出；这不等同于服务端撤销授权。\n\n${status.steps.map(entry => `${entry.step}${entry.code ? `: ${entry.code}` : ''}`).join('\n')}\n\n刷新此页查看结果。`)
})

server.requestTimeout = 10000
server.headersTimeout = 10000
server.on('clientError', (_error, socket) => socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'))

for (let candidate = 9000; candidate <= 9100; candidate++) {
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(candidate, '127.0.0.1', () => {
        server.removeListener('error', reject)
        resolve()
      })
    })
    port = candidate
    break
  } catch (error) {
    if (error.code !== 'EADDRINUSE') throw failure('LOOPBACK_LISTEN_FAILED')
  }
}
if (!port) throw failure('NO_CALLBACK_PORT')
record('probe_ready', { url: `http://localhost:${port}/start`, statusUrl: `http://127.0.0.1:${port}/status`, pid: process.pid })
setTimeout(() => {
  record('probe_stopped', { phase: status.phase })
  server.closeAllConnections()
  server.close(() => process.exit(status.phase === 'passed' ? 0 : 1))
}, 15 * 60 * 1000).unref()
