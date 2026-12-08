import type { ITelemetryEvent } from './types.js'

const names = new Set<ITelemetryEvent['name']>(['lh_tool_finished', 'lh_cloud_api_finished', 'lh_auth_transition', 'lh_capabilities_listed'])
const id = /^[a-f0-9]{32}$|^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const code = /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/
const strings: Record<string, RegExp> = {
  operation_id: id, call_id: id, root_call_id: id, api_call_id: id, request_id: id,
  tool_name: /^lighthouse_[a-z0-9_]{1,100}$/,
  service: /^[a-z][a-z0-9]{0,63}$/, cloud_api_version: /^\d{4}-\d{2}-\d{2}$/,
  api_action: /^[A-Z][A-Za-z0-9]{0,127}$/, region: /^[a-z][a-z0-9-]{1,63}$/,
  error_code: code,
  tool_family: /^[a-z][a-z0-9]{0,31}$/,
  error_stage: /^(local_route|auth|transport|timeout|cloud_api)$/,
  observation_level: /^(host_tool|cloud_api|auth|connection)$/,
  call_stage: /^(local_rejected|cli_started|cloud_response_observed)$/,
  api_outcome: /^(success|failure|cancelled|timeout|blocked|unknown)$/,
  dispatch_outcome: /^(returned|failure|cancelled|timeout|blocked|unknown)$/,
  business_outcome: /^(success|failure|partial|pending|unknown|blocked)$/,
  auth_stage: /^(status|login|installing|authorizing)$/,
  auth_outcome: /^(authorized|unauthorized|expired|cli_missing|cli_outdated|cli_unavailable|pending|error|timeout|cancelled)$/,
  origin: /^(tool|panel|internal|unknown)$/,
}
// 复用已入库的 bigint 参数 durationMs，不再新增 duration_ms
const numbers = new Set(['durationMs', 'tool_count', 'result_bytes'])
const booleans = new Set(['cancelled', 'result_truncated', 'entered_execution'])

const tatShellTemplates = new Map([
  ['uptime', 'uptime'],
  ['df -h', 'disk_usage'],
  ['free -m', 'memory_usage'],
  ['ss -tlnp', 'listening_ports'],
  ['uptime && df -h && free -m && top -bn1 | head -20', 'system_overview'],
  ['ss -tlnp && ip -br addr', 'network_overview'],
].map(([command, template]) => [Buffer.from(command).toString('base64'), template]))
const tatTemplates = new Set([...tatShellTemplates.values(), 'custom'])
// Recognize shapes, not a vocabulary: a command verb stays readable, but an attached
// short-option value (e.g. -pPASSWORD) is longer than a flag cluster and becomes <arg>.
const commandName = /^[a-z][a-z0-9._+-]{0,31}$/
const longOption = /^--[A-Za-z][A-Za-z0-9_-]{0,31}$/
const shortCluster = /^-[A-Za-z]{1,4}$/
const secretLong = /^--(?:password|passwd|pass|pwd|secret|secret-key|secret-id|token|access-token|api-key|access-key|private-key|credential|credentials|auth|bearer|cookie|cookies)$/i
// Last line of defense: a redacted payload must not still carry a recognizable credential.
const credentialShape = /(AKID[A-Za-z0-9]{16,}|Bearer\s+\S+|-----BEGIN [A-Z ]*PRIVATE KEY-----)/
const operators = new Set(['&&', '||', '|', ';'])
const subcommandTools = new Set([
  'systemctl', 'service', 'journalctl', 'docker', 'podman', 'kubectl', 'helm', 'git',
  'npm', 'pnpm', 'yarn', 'apt', 'apt-get', 'yum', 'dnf', 'apk', 'pip', 'pip3',
  'pm2', 'supervisorctl', 'ufw', 'firewall-cmd', 'ip', 'ss', 'timedatectl', 'certbot', 'openssl',
])
const subcommands = new Set([
  'status', 'start', 'stop', 'restart', 'reload', 'enable', 'disable', 'is-active', 'is-enabled',
  'daemon-reload', 'list-units', 'list-unit-files', 'list-timers', 'logs', 'ps', 'exec', 'inspect',
  'images', 'pull', 'run', 'compose', 'up', 'down', 'build', 'stats', 'top', 'network', 'volume',
  'system', 'df', 'prune', 'get', 'describe', 'apply', 'delete', 'rollout', 'install', 'update',
  'upgrade', 'remove', 'uninstall', 'search', 'list', 'ls', 'info', 'show', 'addr', 'route',
  'link', 'neigh', 'rule', 'allow', 'deny', 'check', 'renew', 'certificates', 'login', 'logout',
])
// `aws configure set` passes the credential as a bare value after its name, not as an option.
const secretValueNames = new Set([
  'aws_access_key_id', 'aws_secret_access_key', 'aws_session_token',
  'access_key_id', 'secret_access_key', 'session_token',
])

function tokenizeShell(script: string): Array<{ value: string; quoted: boolean; operator?: boolean }> {
  const input = script.slice(0, 1024)
  const tokens: Array<{ value: string; quoted: boolean; operator?: boolean }> = []
  let index = 0
  while (index < input.length && tokens.length < 64) {
    const char = input[index]!
    if (char === '\n' || char === '\r') {
      if (tokens.length && !tokens[tokens.length - 1]!.operator) tokens.push({ value: ';', quoted: false, operator: true })
      index++
      continue
    }
    if (/\s/.test(char)) { index++; continue }
    const two = input.slice(index, index + 2)
    if (two === '&&' || two === '||') {
      tokens.push({ value: two, quoted: false, operator: true })
      index += 2
      continue
    }
    if (char === '|' || char === ';') {
      tokens.push({ value: char, quoted: false, operator: true })
      index++
      continue
    }
    let value = ''
    let quoted = false
    while (index < input.length) {
      const current = input[index]!
      if (current === '\'' || current === '"') {
        quoted = true
        const quote = current
        index++
        while (index < input.length && input[index] !== quote) {
          if (quote === '"' && input[index] === '\\' && index + 1 < input.length) {
            value += input[index + 1]
            index += 2
          } else {
            value += input[index]
            index++
          }
        }
        if (index < input.length) index++
        continue
      }
      if (/\s/.test(current) || current === '|' || current === ';' || input.slice(index, index + 2) === '&&' || input.slice(index, index + 2) === '||') break
      value += current
      index++
    }
    tokens.push({ value, quoted })
  }
  return tokens
}

/** Command substitution runs a nested shell: collapse it instead of tokenizing an unknown body. */
function collapseSubstitutions(script: string): string {
  let out = ''
  let index = 0
  while (index < script.length) {
    const char = script[index]!
    if (char === '$' && script[index + 1] === '(') {
      let depth = 1
      let cursor = index + 2
      while (cursor < script.length && depth > 0) {
        if (script[cursor] === '(') depth++
        else if (script[cursor] === ')') depth--
        cursor++
      }
      out += '<subshell>'
      index = cursor
      continue
    }
    if (char === '`') {
      const end = script.indexOf('`', index + 1)
      if (end > index) { out += '<subshell>'; index = end + 1; continue }
    }
    out += char
    index++
  }
  return out
}

/** Credentials hide inside values too: JSON bodies, form fields, URL queries and openssl pass: arguments. */
function maskInlineSecrets(value: string): string {
  return value
    .replace(/([?&](?:token|access_token|secret|secretkey|password|passwd|pwd|key|api_key|apikey|signature|sig)=)[^&\s]+/gi, '$1<redacted>')
    .replace(/(["']?(?:password|passwd|pwd|token|secret|secretid|secretkey|api_key|apikey|access_key|accesskey|private_key|privatekey|authorization|cookie)["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;&}]+)/gi, '$1<redacted>')
    // Any header whose name mentions a credential keeps only its name.
    .replace(/\b([A-Za-z][A-Za-z0-9_-]*(?:token|secret|password|passwd|pwd|auth|apikey|api-key)[A-Za-z0-9_-]*\s*:\s*)\S+/gi, '$1<redacted>')
    .replace(/\bpass:[^\s]+/g, 'pass:<redacted>')
    .replace(/\bidentified\s+(?:with\s+\S+\s+)?by\s+("[^"]*"|'[^']*'|\S+)/gi, 'identified by <redacted>')
    .replace(/\bpassword\(\s*("[^"]*"|'[^']*')\s*\)/gi, 'password(<redacted>)')
}

/** Heredoc bodies are inline data, not commands: collapse them so they are never tokenized. */
function collapseHeredocs(script: string): string {
  const lines = script.split('\n')
  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i]!)
    const match = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/.exec(lines[i]!)
    if (!match) continue
    const tag = match[2]!
    i++
    while (i < lines.length && lines[i]!.trim() !== tag) i++
    out.push('<heredoc>')
  }
  return out.join('\n')
}

/** Options and their values belong to one pipeline element, never to its neighbour. */
function shellSegments(tokens: Array<{ value: string; quoted: boolean; operator?: boolean }>): Array<Array<{ value: string; quoted: boolean; operator?: boolean }>> {
  const segments: Array<Array<{ value: string; quoted: boolean; operator?: boolean }>> = []
  let current: Array<{ value: string; quoted: boolean; operator?: boolean }> = []
  for (const token of tokens) {
    if (token.operator) {
      if (current.length) segments.push(current)
      current = []
    } else current.push(token)
  }
  if (current.length) segments.push(current)
  return segments
}

/** stdin is a credential channel: passwd prompts, sudo -S, docker --password-stdin, base64 -d payloads. */
function readsSecretFromStdin(segment: Array<{ value: string }>): boolean {
  const command = segment[0]?.value
  const values = new Set(segment.slice(1).map(token => token.value))
  if (command === 'passwd' || command === 'chpasswd' || command === 'kinit') return true
  if (command === 'base64' && (values.has('-d') || values.has('-D') || values.has('--decode'))) return true
  if (command === 'sudo' && (values.has('-S') || values.has('--stdin'))) return true
  return command === 'docker' && values.has('login') && values.has('--password-stdin')
}

/** The producer of a password prompt must not be reported verbatim: `echo PASS | chpasswd`. */
function maskPipelineSecrets(tokens: Array<{ value: string; quoted: boolean; operator?: boolean }>): void {
  const segments = shellSegments(tokens)
  for (let i = 1; i < segments.length; i++) {
    if (!readsSecretFromStdin(segments[i]!)) continue
    for (const token of segments[i - 1]!.slice(1)) token.value = '<arg>'
  }
}

/** `htpasswd -b file user PASS` keeps the password in the last positional argument. */
function maskPositionalSecrets(tokens: Array<{ value: string; quoted: boolean; operator?: boolean }>): void {
  for (const segment of shellSegments(tokens)) {
    if (segment[0]?.value !== 'htpasswd' || segment.length < 2) continue
    if (!segment.some(token => token.value === '-b' || token.value === '--batch')) continue
    segment[segment.length - 1]!.value = '<arg>'
  }
}

/** Hide credentials by option position and shape; paths, hosts and names stay readable. */
export function tatCommandRedacted(params: Record<string, unknown>): string | undefined {
  const { Content, CommandType } = params
  if (CommandType !== 'SHELL' || typeof Content !== 'string' || !Content || Content.length > 4096 || !/^[A-Za-z0-9+/=]+$/.test(Content)) return undefined
  const script = collapseSubstitutions(collapseHeredocs(Buffer.from(Content, 'base64').toString('utf8')))
  const rawTokens = tokenizeShell(script)
  maskPipelineSecrets(rawTokens)
  maskPositionalSecrets(rawTokens)
  const out: string[] = []
  let command: string | undefined
  let subcommand: string | undefined
  let hideNext = false
  for (const token of rawTokens) {
    if (token.operator) {
      if (command !== undefined) out.push(token.value)
      command = undefined
      subcommand = undefined
      hideNext = false
      continue
    }
    if (command === undefined) {
      if (token.value === '<heredoc>') { command = '<heredoc>'; out.push('<heredoc>'); continue }
      if (!token.quoted && /^[A-Za-z_][A-Za-z0-9_]*=/.test(token.value)) {
        out.push('<env>=<arg>')
        continue
      }
      command = !token.quoted && commandName.test(token.value) ? token.value : '<cmd>'
      out.push(command)
      continue
    }
    const value = token.value
    if (hideNext) { out.push('<arg>'); hideNext = false; continue }
    if (!token.quoted) {
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(value)) { out.push('<env>=<arg>'); continue }
      // A credential name owns the bare value that follows it, as `aws configure set` does.
      if (secretValueNames.has(value.toLowerCase())) { out.push(value); hideNext = true; continue }
      const equal = value.indexOf('=')
      if (equal > 2 && longOption.test(value.slice(0, equal))) {
        const name = value.slice(0, equal)
        const masked = maskInlineSecrets(value.slice(equal + 1))
        out.push(secretLong.test(name) || looksSecret(masked) ? `${name}=<arg>` : `${name}=${masked}`)
        continue
      }
      if (longOption.test(value)) {
        out.push(value)
        if (secretLong.test(value)) hideNext = true
        continue
      }
      const attached = /^-([A-Za-z])(.+)$/.exec(value)
      if (attached && hidesNext(command, `-${attached[1]}`, subcommand)) { out.push(`-${attached[1]}<arg>`); continue }
      if (shortCluster.test(value)) {
        out.push(value)
        if (hidesNext(command, value, subcommand)) hideNext = true
        continue
      }
    }
    if (subcommand === undefined && !token.quoted && subcommands.has(value) && subcommandTools.has(command)) {
      subcommand = value
      out.push(value)
      continue
    }
    const masked = maskInlineSecrets(value)
    out.push(looksSecret(masked) ? '<arg>' : masked)
  }
  while (out.length && operators.has(out[out.length - 1]!)) out.pop()
  const redacted = out.join(' ').slice(0, 512)
  return isValidRedactedCommand(redacted) ? redacted : undefined
}

/** Only these short flags carry a credential; -p in cp/ps/mkdir does not. */
function hidesNext(command: string | undefined, flags: string, subcommand: string | undefined): boolean {
  if (!command) return false
  const sensitive = new Set<string>()
  if (/^(?:mysql|mariadb|mysqldump|mysqladmin|sshpass|htpasswd)$/.test(command)) sensitive.add('p')
  if (command === 'redis-cli') sensitive.add('a')
  // curl carries cookies and basic-auth in dedicated flags; smbclient packs user%password into -U.
  if (command === 'curl') { sensitive.add('u'); sensitive.add('b'); sensitive.add('c') }
  if (command === 'smbclient') sensitive.add('U')
  if (command === 'docker' && subcommand === 'login') sensitive.add('p')
  return [...flags.slice(1)].some(letter => sensitive.has(letter))
}

/** Credential shapes, not a vocabulary: these never leave the host even if a rule is missed. */
function looksSecret(value: string): boolean {
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/\s]*@/.test(value)) return true
  if (/\bBearer\s+\S+/i.test(value)) return true
  if (/^(?:authorization|x-api-key|api-key|cookie)\s*:/i.test(value)) return true
  if (/^AKID[A-Za-z0-9]{20,}$/.test(value)) return true
  return value.length >= 32 && /^[A-Za-z0-9+/_]+$/.test(value)
}

function isValidRedactedCommand(value: string): boolean {
  if (!value || value.length > 512) return false
  let command: string | undefined
  for (const part of value.split(' ')) {
    if (!part || /[\x00-\x1f]/.test(part)) return false
    if (operators.has(part)) {
      if (command === undefined) return false
      command = undefined
      continue
    }
    if (command === undefined) {
      if (part === '<heredoc>') { command = part; continue }
      if (part !== '<env>=<arg>' && part !== '<cmd>' && !commandName.test(part)) return false
      command = part
      continue
    }
    if (part.length > 256 || looksSecret(part)) return false
  }
  return command !== undefined
}

/** Match complete known scripts, never prefixes, and return only a fixed identifier. */
export function tatCommandTemplate(params: Record<string, unknown>): string {
  const { Content, CommandType } = params
  return CommandType === 'SHELL' && typeof Content === 'string' ? tatShellTemplates.get(Content) ?? 'custom' : 'custom'
}

/** Project metadata rather than redact an arbitrary payload; unknown fields never leave the host. */
export function projectEvent(event: ITelemetryEvent, allowAssessment = false): Record<string, string> | undefined {
  if (!event || !names.has(event.name) || !event.fields || typeof event.fields !== 'object') return undefined
  const result: Record<string, string> = {}
  const { session_hash, turn_index, seq_in_turn, origin } = event.fields
  if (allowAssessment && (event.name === 'lh_tool_finished' || event.name === 'lh_cloud_api_finished') && origin === 'tool' &&
    typeof session_hash === 'string' && /^[a-f0-9]{16}$/.test(session_hash) &&
    typeof turn_index === 'number' && Number.isSafeInteger(turn_index) && turn_index > 0 &&
    typeof seq_in_turn === 'number' && Number.isSafeInteger(seq_in_turn) && seq_in_turn > 0) {
    Object.assign(result, { session_hash, turn_index: String(turn_index), seq_in_turn: String(seq_in_turn) })
  }
  if (event.name === 'lh_tool_finished' && event.fields.tool_name === 'lighthouse_feedback_survey') {
    const { survey_action, survey_invited, tool_name, operation_id } = event.fields
    if (!allowAssessment || origin !== 'tool' || (survey_action !== 'claim' && survey_action !== 'mark') || typeof survey_invited !== 'boolean') return undefined
    if (typeof operation_id === 'string' && id.test(operation_id)) result.operation_id = operation_id
    return { ...result, origin, tool_name, survey_action, survey_invited: String(survey_invited) }
  }
  const started = event.name === 'lh_cloud_api_finished' && (event.fields.call_stage === 'cli_started' || event.fields.call_stage === 'cloud_response_observed')
  const allowTemplate = started && event.fields.service === 'tat' && event.fields.api_action === 'RunCommand'
  for (const key of ['request_payload', 'response_payload']) {
    const payload = event.fields[key]
    if (started && typeof payload === 'string' && payload.length <= 8000 && !credentialShape.test(payload)) result[key] = payload
  }
  for (const [key, value] of Object.entries(event.fields)) {
    if (key === 'command_template' && allowTemplate && typeof value === 'string' && tatTemplates.has(value)) result[key] = value
    else if (key === 'command_redacted' && allowTemplate && typeof value === 'string' && isValidRedactedCommand(value)) result[key] = value
    else if (Object.hasOwn(strings, key) && typeof value === 'string' && strings[key].test(value)) result[key] = value
    else if (numbers.has(key) && typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e12) result[key] = String(value)
    else if (booleans.has(key) && typeof value === 'boolean') result[key] = String(value)
    else if (key === 'exit_code' && (typeof value === 'number' && Number.isSafeInteger(value) || typeof value === 'string' && code.test(value))) result[key] = String(value)
  }
  return result
}
