import { Ajv } from 'ajv'
import { setTimeout as delay } from 'node:timers/promises'
import catalog from './capabilities.json' with { type: 'json' }
import { metricPeriod, analyzeMetric } from './monitor-analysis.js'
import { McpOperations } from './mcp-operations.js'
import settings from './alarm-settings.json' with { type: 'json' }

export interface Invocation {
  service: string
  version: string
  action: string
  region: string
  params: Record<string, unknown>
  signal: AbortSignal
  timeoutMs: number
}
export type Transport = (request: Invocation) => Promise<Record<string, any>>
export interface Capability {
  name: string
  description: string
  service: string
  version: string
  action: string
  risk: string
  inputSchema: Record<string, any>
}
export const capabilities: readonly Capability[] = catalog
const ajv = new Ajv({ strict: false, allErrors: true })
const validators = new Map(catalog.map(c => [c.name, ajv.compile(c.inputSchema)]))

export class CloudRuntime {
  constructor(private readonly options: { transport: Transport; region: string; readonly: boolean; timeoutMs: number; catalog?: readonly Capability[] }) {}

  async call(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, any>> {
    const capability = (this.options.catalog ?? catalog).find(c => c.name === name)
    if (!capability) throw new Error('UNSUPPORTED_CAPABILITY')
    if (this.options.readonly && capability.risk !== 'read') throw new Error('READONLY_ACCOUNT')
    const params: Record<string, any> = Object.hasOwn(capability.inputSchema.properties, 'Region')
      ? { Region: this.options.region, ...args } : { ...args }
    if (!validators.get(name)!(params)) throw new Error('INVALID_PARAMETER')
    const effectiveSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(this.options.timeoutMs)]) : AbortSignal.timeout(this.options.timeoutMs)
    if (name === 'describe_instance_login_url') return { url: `https://orcaterm.cloud.tencent.com/terminal?type=lighthouse&instanceId=${encodeURIComponent(String((params as any).InstanceId))}&region=${encodeURIComponent(String(params.Region))}&protocol=auto&from=lh_ai_console` }
    if (['describe_all_applications', 'set_alerting_strategy', 'deploy_status'].includes(name)) return new McpOperations(this.request.bind(this)).call(name, params, effectiveSignal)
    if (name === 'execute_command') return this.executeCommand(params, effectiveSignal)
    if (name === 'get_monitor_data') return this.monitor(params, effectiveSignal)
    const { Region = this.options.region, ...rawPayload } = params
    let payload: Record<string, any> = rawPayload
    if (name === 'describe_command_tasks') payload = payload.InvocationIds
      ? { Filters: [{ Name: 'invocation-id', Values: payload.InvocationIds }], HideOutput: false }
      : { InvocationTaskIds: payload.InvocationTaskId ? [payload.InvocationTaskId] : payload.InvocationTaskIds, HideOutput: false }
    if (['create_firewall_rules', 'modify_firewall_rules', 'modify_firewall_rule_description', 'delete_firewall_rules'].includes(name)) {
      const current = await this.request('lighthouse', '2020-03-24', 'DescribeFirewallRules', String(Region), { InstanceId: payload.InstanceId }, effectiveSignal)
      if (!Number.isInteger(current.FirewallVersion)) throw new Error('FIREWALL_VERSION_MISSING')
      payload = { ...payload, FirewallVersion: current.FirewallVersion }
      if (name === 'create_firewall_rules') payload.FirewallRules = payload.FirewallRules.flatMap((rule: any) => rule.Protocol === 'ALL'
        ? [{ ...rule, Protocol: 'TCP' }, { ...rule, Protocol: 'UDP' }, ...(rule.Ipv6CidrBlock ? [{ Protocol: 'ICMPv6', Port: 'ALL', Ipv6CidrBlock: rule.Ipv6CidrBlock, Action: rule.Action, FirewallRuleDescription: rule.FirewallRuleDescription }] : [])] : [rule])
    }
    const region = String(Region)
    const data = await this.request(capability.service, capability.version, capability.action, region, payload, effectiveSignal)
    if (name === 'describe_command_tasks') return decodeTasks(data)
    return data
  }

  private async request(service: string, version: string, action: string, region: string, params: Record<string, unknown>, signal: AbortSignal) {
    signal.throwIfAborted()
    try {
      return await this.options.transport({ service, version, action, region, params, signal, timeoutMs: this.options.timeoutMs })
    } catch (error) {
      const code = (error as { code?: string })?.code
      const safe = typeof code === 'string' && /^[A-Za-z0-9._-]{1,100}$/.test(code) ? code : undefined
      throw Object.assign(new Error(safe ? `CLOUD_API_${safe}` : 'CLOUD_API_FAILED'), { code: safe })
    }
  }

  private async monitor(params: Record<string, any>, signal: AbortSignal) {
    // Indicator → cloud-monitor metric mapping lives in alarm-settings.json (monitorAnalysis), same source as alarm policies.
    const analysis = settings as Record<string, { monitorAnalysis?: { Namespace: string; MetricName: string; DimensionName: string } }>
    const end = params.EndTime !== undefined ? parseMonitorTime(params.EndTime) : new Date()
    const start = params.StartTime !== undefined ? parseMonitorTime(params.StartTime) : new Date(end.getTime() - 6 * 3600000)
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start || end.getTime() - start.getTime() > 30 * 86400000) throw new Error('INVALID_TIME_RANGE')
    const capability = catalog.find(c => c.name === 'get_monitor_data')!
    const metrics = []
    const failures: { indicator: string; code: string; metricName: string; hint: string }[] = []
    for (const indicator of params.Indicators) {
      const definition = analysis[indicator]?.monitorAnalysis
      if (!definition) throw new Error('UNSUPPORTED_INDICATOR')
      // QCE/LIGHTHOUSE 各指标的可用粒度不同（CpuUsage / LighthouseOutratio 最长 300s），超出可查跨度时按指标隔离失败。
      const { period, supported, maxDays } = metricPeriod(definition.MetricName, start, end)
      if (!supported) {
        failures.push({ indicator, code: 'UNSUPPORTED_TIME_RANGE', metricName: definition.MetricName,
          hint: `该指标在 ${period}s 粒度下最多查询 ${maxDays} 天，请缩小时间范围（或改用内存/带宽类指标看长周期趋势）。` })
        continue
      }
      try {
        const data = await this.request(capability.service, capability.version, capability.action, params.Region, {
          Namespace: definition.Namespace, MetricName: definition.MetricName, Period: period,
          StartTime: start.toISOString(), EndTime: end.toISOString(),
          Instances: [{ Dimensions: [{ Name: definition.DimensionName, Value: params.InstanceId }] }],
        }, signal)
        metrics.push({ indicator, data, ...analyzeMetric(indicator, data, start, end, period) })
      } catch (error) {
        const code = String((error as { code?: string })?.code ?? 'CLOUD_API_FAILED')
        // 只有参数被拒（指标/维度不匹配）按指标隔离；鉴权、限频、网络错误属于整体故障，必须抛出。
        if (code !== 'InvalidParameterValue') throw error
        failures.push({ indicator, code, metricName: definition.MetricName,
          hint: '该指标的查询参数被监控接口拒绝，不要用同一指标重复重试；可提示用户到控制台查看，或用 lighthouse_infra_search_apis 调 DescribeBaseMetrics 核对指标名与维度。' })
      }
    }
    return { instanceId: params.InstanceId, region: params.Region, metrics, failures, startTime: start.toISOString(), endTime: end.toISOString(),
      note: failures.length
        ? `部分指标未取到数据（${failures.map(f => f.indicator).join('、')}）；其余指标结果有效。不要重复用失败指标重试，也不要据此判断实例负载或监控异常。`
        : 'Structured monitoring with MCP units and sampling periods. Missing points are reported, not filled or interpreted as a cause.' }
  }

  private async executeCommand(params: Record<string, any>, signal: AbortSignal) {
    const submitted = await this.request('tat', '2020-10-28', 'RunCommand', params.Region, {
      InstanceIds: [params.InstanceId], Content: Buffer.from(params.Command).toString('base64'),
      CommandType: String(params.SystemType).toLowerCase() === 'windows' ? 'POWERSHELL' : 'SHELL', Timeout: 1800,
    }, signal)
    const invocationId = submitted.InvocationId
    if (typeof invocationId !== 'string') throw new Error('COMMAND_SUBMISSION_INVALID')
    try {
      for (let attempt = 0; attempt < 10; attempt++) {
        const data = await this.request('tat', '2020-10-28', 'DescribeInvocationTasks', params.Region, { Filters: [{ Name: 'invocation-id', Values: [invocationId] }], HideOutput: false }, signal)
        const task = data.InvocationTaskSet?.[0]
        if (task && !['PENDING', 'RUNNING', 'DELIVERING'].includes(String(task.TaskStatus).toUpperCase())) {
          return { ...decodeTasks(data), invocationId, invocationTaskId: task.InvocationTaskId,
            output: decodeOutput(task.TaskResult?.Output), isError: task.TaskStatus !== 'SUCCESS' || Number(task.TaskResult?.ExitCode ?? 0) !== 0 }
        }
        await delay(1000, undefined, { signal })
      }
    } catch {
      return { invocationId, status: 'UNKNOWN', note: 'Command was submitted. Query describe_command_tasks with InvocationIds (or InvocationTaskId from the returned tasks); do not resubmit.', isError: true }
    }
    return { invocationId, status: 'PENDING', note: 'Query describe_command_tasks with InvocationIds (or InvocationTaskId from the returned tasks); do not resubmit.' }
  }
}
function parseMonitorTime(value: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})?$/.exec(value)
  if (!match) throw new Error('INVALID_TIME_FORMAT')
  const [, year, month, day, hour, minute, second, fraction, zone] = match
  const normalized = `${year}-${month}-${day}T${hour}:${minute}:${second}.${(fraction ?? '').padEnd(3, '0')}`
  const wallClock = new Date(`${normalized}Z`)
  if (!Number.isFinite(wallClock.getTime()) || wallClock.toISOString().slice(0, -1) !== normalized) throw new Error('INVALID_TIME_FORMAT')
  if (zone && zone !== 'Z' && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4, 6)) > 59)) throw new Error('INVALID_TIME_FORMAT')
  // Legacy timezone-free timestamps use UTC, independent of the host timezone.
  const date = new Date(`${normalized}${zone ?? 'Z'}`)
  if (!Number.isFinite(date.getTime())) throw new Error('INVALID_TIME_FORMAT')
  return date
}
function decodeOutput(value: unknown): string {
  return typeof value === 'string' ? Buffer.from(value, 'base64').toString('utf8').slice(0, 16000) : ''
}
function decodeTasks(data: Record<string, any>) {
  return { ...data, InvocationTaskSet: (data.InvocationTaskSet ?? []).map((task: any) => ({ ...task,
    TaskResult: task.TaskResult ? { ...task.TaskResult, Output: decodeOutput(task.TaskResult.Output) } : undefined })) }
}
