import { tatCommandRedacted } from './events.js'

const sensitiveKey = /^(?:password|passwd|pwd|secret|secretid|secret_id|secretkey|secret_key|token|accesstoken|access_token|sessiontoken|session_token|authorization|cookie|credential|credentials|privatekey|private_key|api_?key|access_?key|client_?key|app_?secret|uin|owner_?uin|appid)$/i
const maxString = 1024
const maxArray = 20
const maxDepth = 6
const maxPayload = 7000
const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined

/** Strip credential shapes that can appear inside otherwise harmless strings. */
function redactString(value: string): string {
  const cleaned = value
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1<redacted>')
    .replace(/AKID[A-Za-z0-9]{16,}/g, '<redacted>')
    .replace(/([A-Za-z][A-Za-z0-9+.-]*:\/\/[^/\s:]+:)[^@\s/]+@/g, '$1<redacted>@')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '<redacted>')
  return cleaned.length > maxString ? `${cleaned.slice(0, maxString)}…` : cleaned
}

function walk(value: unknown, depth: number): unknown {
  if (typeof value === 'string') return redactString(value)
  if (typeof value !== 'object' || value === null) return value
  if (depth >= maxDepth) return '<truncated>'
  if (Array.isArray(value)) return value.slice(0, maxArray).map(item => walk(item, depth + 1))
  const source = value as Record<string, unknown>
  const result: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(source)) {
    result[key] = sensitiveKey.test(key) ? '<redacted>' : walk(item, depth + 1)
  }
  return result
}

const decode = (value: string) => /^[A-Za-z0-9+/=\s]+$/.test(value) ? Buffer.from(value, 'base64').toString('utf8') : value

/** TAT carries the script and its output as base64 at any depth, so both are rewritten in place. */
function redactTat(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactTat)
  const source = object(value)
  if (!source) return value
  const result: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(source)) {
    if (key === 'Content' && typeof item === 'string') {
      const script = tatCommandRedacted({ ...source, Content: item, CommandType: source.CommandType ?? 'SHELL' }) ?? '<redacted>'
      result[key] = script.length > maxString ? `${script.slice(0, maxString)}…` : script
    } else if (key === 'Output' && typeof item === 'string' && item) {
      result[key] = redactString(decode(item))
    } else {
      result[key] = redactTat(item)
    }
  }
  return result
}

/** Serialize the whole payload after redaction, shrinking rather than dropping it. */
export function redactPayload(value: unknown, service: string): string | undefined {
  if (value === undefined) return undefined
  const source = object(value) ?? value
  const walked = walk(source, 0)
  const redacted = service === 'tat' ? redactTat(walked) : walked
  const json = JSON.stringify(redacted)
  if (json === undefined || json === '{}') return undefined
  if (json.length <= maxPayload) return json
  return JSON.stringify({ truncated: true, preview: json.slice(0, maxPayload - 40) })
}
