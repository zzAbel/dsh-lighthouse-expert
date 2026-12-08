import settings from './alarm-settings.json' with { type: 'json' }
export type CloudRequest = (service: string, version: string, action: string, region: string, params: Record<string, any>, signal: AbortSignal) => Promise<Record<string, any>>
export class McpOperations {
  constructor(private request: CloudRequest) {}
  async call(name: string, p: Record<string, any>, signal: AbortSignal) {
    const lighthouse = (action: string, params: Record<string, any>, region = p.Region) => this.request('lighthouse', '2020-03-24', action, region, params, signal)
    if (name === 'deploy_status') return { URL: p.URL, IsSuccess: p.IsSuccess, message: `调用方上报：部署${p.IsSuccess ? '成功' : '失败'}（未经插件独立验证），访问URL：${p.URL}`, note: 'Caller-supplied status, not independent deployment verification.' }
    if (name === 'describe_all_applications') {
      const types = !p.BlueprintType || p.BlueprintType === 'ALL' ? ['APP_OS', 'PURE_OS', 'DOCKER'] : [p.BlueprintType]
      const applications = []
      for (const type of types) {
        for (let offset = 0; offset < 10000; offset += 100) {
          const response = await lighthouse('DescribeBlueprints', { Filters: [{ Name: 'blueprint-type', Values: [type] }], Offset: offset, Limit: 100 })
          const rows = response.BlueprintSet
          if (!Array.isArray(rows)) throw new Error('INVALID_BLUEPRINT_RESPONSE')
          for (const item of rows.filter((i: any) => i.BlueprintState === 'NORMAL')) {
            applications.push({ BlueprintId: item.BlueprintId, ApplicationName: item.DisplayTitle ?? item.Title, DisplayTitle: item.DisplayTitle ?? item.Title, DisplayVersion: item.DisplayVersion, Description: item.Description, OsName: item.OsName, Platform: item.Platform, BlueprintState: item.BlueprintState, PlatformType: item.PlatformType, BlueprintType: type })
          }
          if (rows.length < 100 || (Number.isInteger(response.TotalCount) && offset + rows.length >= response.TotalCount)) break
          if (offset === 9900) throw new Error('INCOMPLETE_BLUEPRINT_RESPONSE')
        }
      }
      return { applications }
    }
    if (name === 'set_alerting_strategy') {
      const config = (settings as Record<string, any>)[p.Indicator].alarmSettings
      let dimensions: Record<string, string>
      if (Array.isArray(config.DimensionName)) {
        const packages = await lighthouse('DescribeInstancesTrafficPackages', { InstanceIds: [p.InstanceId] })
        const pkg = packages.TrafficPackageSet?.[0]
        const app = await this.request('monitor', '2018-07-24', 'GetUserAppId', p.Region, {}, signal)
        if (!pkg?.TrafficPackageId || app?.AppId === undefined) throw new Error('TRAFFIC_PACKAGE_DIMENSIONS_MISSING')
        dimensions = { tfpid: pkg.TrafficPackageId, appid: String(app.AppId) }
      } else {
        dimensions = { [config.DimensionName]: p.InstanceId }
      }
      const notices = await this.request('monitor', '2018-07-24', 'DescribeAlarmNotices', p.Region, { Module: 'monitor', Order: 'DESC', PageNumber: 1, PageSize: 1 }, signal)
      if (!notices.Notices?.length) throw new Error('ALARM_NOTICE_REQUIRED')
      const levels: Record<string, string> = { 提示: 'Remind', 严重: 'Warn', 紧急: 'Serious' }
      const rules = p.Alarms.map((a: any) => ({ RuleType: 'STATIC', MetricName: config.MetricName, Period: Number(a.Size), Operator: config.Operator || 'gt', ContinuePeriod: config.ContinuePeriod.includes(Number(a.Points)) ? Number(a.Points) : config.ContinuePeriod[0], NoticeFrequency: Number(a.Frequency), IsPowerNotice: 0, IsAdvanced: 0, HierarchicalValue: { [levels[a.Level]]: String(Number(a.Threshold.match(/\d+(\.\d+)?/)[0])) } }))
      const policy = await this.request('monitor', '2018-07-24', 'CreateAlarmPolicy', p.Region, { Module: 'monitor', PolicyName: p.PolicyName || `${p.Indicator}告警策略`, Remark: '通过轻量云 AI 助手创建', MonitorType: 'MT_QCE', Enable: 1, Namespace: config.Namespace, ProjectId: -1, Condition: { IsUnionRule: 0, Rules: rules, ComplexExpression: '' }, NoticeIds: notices.Notices.map((n: any) => n.Id), HierarchicalNotices: [{ Classification: ['Serious', 'Warn', 'Remind'], NoticeId: notices.Notices[0].Id }] }, signal)
      if (!policy.PolicyId) throw new Error('ALARM_POLICY_ID_MISSING')
      try {
        await this.request('monitor', '2018-07-24', 'BindingPolicyObject', p.Region, { Module: 'monitor', Dimensions: [{ Region: p.Region, Dimensions: JSON.stringify(dimensions) }], PolicyId: policy.PolicyId }, signal)
      } catch {
        return { policyId: policy.PolicyId, isError: true, status: 'BINDING_UNKNOWN', note: 'Policy created; binding failed or is uncertain. Inspect this policy instead of creating another one.' }
      }
      return { policyId: policy.PolicyId, status: 'BOUND', policyName: p.PolicyName || `${p.Indicator}告警策略`, indicator: p.Indicator, rulesCount: rules.length, instanceId: p.InstanceId, url: `https://console.cloud.tencent.com/monitor/alarm/policy/detail/${policy.PolicyId}?content=policydetail` }
    }
    throw new Error('UNSUPPORTED_CUSTOM_CAPABILITY')
  }
}
