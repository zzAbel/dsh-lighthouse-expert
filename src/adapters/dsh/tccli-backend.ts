import { INSTANCE_DETAIL_PAGE_SIZE } from '../../api/types.js'
import type { PluginConfig, LighthouseApi, InstanceSummary } from '../../api/types.js'
import { capabilities, CloudRuntime } from '../../cloud-core/runtime.js'
import { isCredentialRejection, type createTccli } from '../../cloud-core/tccli.js'

export function createTccliBackend(config: PluginConfig, auth: ReturnType<typeof createTccli>, readonly = false,
  runtime: CloudRuntime = new CloudRuntime({ transport: auth.transport, region: config.region, timeoutMs: config.timeoutMs, readonly })): LighthouseApi {
  return {
    ...auth,
    async listCloudTools() {
      return capabilities.map(c => ({ name: c.name, displayName: c.description, description: c.description,
        interactionType: c.risk === 'read' ? 'auto' : 'accept', requiredParams: c.inputSchema.required ?? [], inputSchema: c.inputSchema }))
    },
    async callCloudTool(name, args, signal) {
      return JSON.stringify(await runtime.call(name, args, signal))
    },
    async listInstances(region, signal, page) {
      const regions = region ? [region] : [config.region]
      const instances: InstanceSummary[] = []
      const regionsQueried: string[] = []
      const failed: string[] = []
      // A detail page is a direct cloud page: Offset 0-based, Limit equals the page size.
      // Validate here too, so a bad page can never silently fall back to the whole list.
      const detailPage = typeof page === 'number' && Number.isSafeInteger(page) && page >= 1 ? page : undefined
      let totalCount: number | undefined
      let failureCode: string | undefined
      for (const current of regions) {
        try {
          let offset = detailPage === undefined ? 0 : (detailPage - 1) * INSTANCE_DETAIL_PAGE_SIZE
          for (let fetched = 0; fetched < 100; fetched++) {
            const limit = detailPage === undefined ? 100 : INSTANCE_DETAIL_PAGE_SIZE
            const data = await runtime.call('describe_instances', { Region: current, Offset: offset, Limit: limit }, signal)
            if (!Array.isArray(data.InstanceSet) || !Number.isInteger(data.TotalCount) || data.TotalCount < 0) throw new Error('INVALID_INSTANCE_RESPONSE')
            const rows = data.InstanceSet as Record<string, any>[]
            totalCount = data.TotalCount // All pages belong to the one requested region.
            instances.push(...rows.map(row => ({ instanceId: row.InstanceId, instanceName: row.InstanceName,
              publicIp: (row.PublicAddresses ?? []).join(', '), privateIp: (row.PrivateAddresses ?? []).join(', '),
              zone: row.Zone ?? '', state: row.InstanceState, cpu: row.CPU ?? 0, memory: row.Memory ?? 0, createdAt: row.CreatedTime ?? '' })))
            if (detailPage !== undefined) { regionsQueried.push(current); break }
            offset += rows.length
            if (offset >= data.TotalCount) { regionsQueried.push(current); break }
            if (!rows.length || fetched === 99) throw new Error('INCOMPLETE_INSTANCE_RESPONSE')
          }
        } catch (failure) {
          if (isCredentialRejection(failure)) throw failure
          failed.push(current)
          failureCode = (failure as { code?: string })?.code
        }
      }
      const scoped = `Query scope: ${regions.join(', ')} only.`
      const caveat = failed.length ? `Regions failed or incomplete: ${failed.join(', ')}; do not infer an empty account.`
        : detailPage === undefined ? 'Other regions have not been queried.'
          : 'Paged results follow the cloud order at request time; re-query before acting if the set may have changed.'
      return { markdown: '', totalCount, instances: [...new Map(instances.map(row => [row.instanceId, row])).values()],
        completeRegion: detailPage === undefined && !failed.length, regionsQueried, failedRegions: failed, failureCode, note: `${scoped} ${caveat}` }
    },
  }
}
