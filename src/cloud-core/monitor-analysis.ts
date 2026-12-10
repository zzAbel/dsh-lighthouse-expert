export function monitorPeriod(start: Date, end: Date): number {
  const duration = end.getTime() - start.getTime()
  return duration > 8 * 86400000 ? 86400 : duration > 3 * 86400000 ? 3600 : duration > 3600000 ? 300 : 60
}
// 各指标实际支持的统计周期，见轻量应用服务器监控指标（Namespace QCE/LIGHTHOUSE）：
// CpuUsage / LighthouseOutratio 最长 300s，DiskUsage 最短 60s，其余指标覆盖 10s~86400s。
const metricPeriods: Record<string, number[]> = {
  CpuUsage: [10, 60, 300],
  MemUsage: [10, 60, 300, 3600, 86400],
  DiskUsage: [60, 300, 3600, 86400],
  LighthouseIntraffic: [10, 60, 300, 3600, 86400],
  LighthouseOuttraffic: [10, 60, 300, 3600, 86400],
  LighthouseOutratio: [10, 60, 300],
}
// GetMonitorData 单次最多返回 1440 个点，超出部分会被截断，因此按指标的粒度上限反推最大可查跨度。
const MAX_DATA_POINTS = 1440
export function metricPeriod(metricName: string, start: Date, end: Date): { period: number; supported: boolean; maxDays: number } {
  const wanted = monitorPeriod(start, end)
  const allowed = metricPeriods[metricName] ?? [wanted]
  const period = allowed.filter(value => value <= wanted).at(-1) ?? allowed[0]
  const maxSeconds = MAX_DATA_POINTS * period
  const duration = (end.getTime() - start.getTime()) / 1000
  return { period, supported: duration <= maxSeconds, maxDays: Math.round((maxSeconds / 86400) * 10) / 10 }
}
const units: Record<string, string> = { CPU利用率: '%', 内存利用率: '%', 公网出带宽: 'MBytes/s', 公网入带宽: 'MBytes/s', 磁盘利用率: '%', 出带宽使用率: '%' }
export function analyzeMetric(indicator: string, data: any, start: Date, end: Date, period: number) {
  const point = data.DataPoints?.[0]
  const values = point?.Values ?? [], timestamps = point?.Timestamps ?? []
  const dataMap: Record<string, number> = {}
  for (let i = 0; i < values.length; i++) {
    const raw = timestamps[i], numeric = Number(raw)
    const time = Number.isFinite(numeric) ? (numeric < 1e12 ? numeric * 1000 : numeric) : Date.parse(raw)
    if (Number.isFinite(time) && typeof values[i] === 'number' && Number.isFinite(values[i])) dataMap[new Date(time).toISOString()] = values[i]
  }
  const step = period * 1000
  const last = Math.min(Math.floor(end.getTime() / step) * step, Math.floor(Date.now() / step) * step - step)
  const actual = new Set(Object.keys(dataMap).map(t => Date.parse(t)))
  const missingPeriods: { start: string; end: string; points: number }[] = []
  // Align the expected grid to the observed points instead of the query edges: Tencent Cloud day points use a
  // UTC+8 calendar day, so a UTC-midnight grid would mark every bucket missing for long-range queries.
  // The phase comes from the first two consecutive points in the window; isolated points never define it.
  // The grid then extends back to the first slot at or after the query start, so leading gaps are reported too.
  const observed = [...actual].filter(t => t >= start.getTime() && t < end.getTime()).sort((x, y) => x - y)
  const phase = observed.find((t, i) => i > 0 && t - observed[i - 1] === step)
  const anchor = phase ?? Math.ceil(start.getTime() / step) * step
  const first = anchor - Math.floor((anchor - start.getTime()) / step) * step
  for (let t = first; t <= last; t += step) {
    if (actual.has(t)) continue
    const previous = missingPeriods.at(-1)
    if (previous && Date.parse(previous.end) + step === t) { previous.end = new Date(t).toISOString(); previous.points++ }
    else missingPeriods.push({ start: new Date(t).toISOString(), end: new Date(t).toISOString(), points: 1 })
  }
  const valid = Object.values(dataMap)
  return { unit: units[indicator], period, dataMap, missingPeriods, hasMissingData: missingPeriods.length > 0,
    statistics: valid.length ? { count: valid.length, min: Math.min(...valid), max: Math.max(...valid), average: valid.reduce((a,b) => a+b,0)/valid.length } : { count: 0 },
    note: 'Missing points are not filled with zero and do not prove shutdown/OOM. Units follow MCP indicator definitions; no numerical unit conversion.' }
}
