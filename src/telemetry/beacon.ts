/** Public ingestion identifier bundled with official releases; empty disables reporting. */
export const BEACON_PUBLIC_APP_KEY = '0WEB079GFNY3O0IW'

export interface IBeaconEvent {
  eventCode: string
  eventTime: string
  mapValue: Record<string, string>
}

/** Official OpenAPI encoding, in addition to JSON escaping. */
export function escapeBeaconValue(value: string): string {
  return value.replace(/[|&=+]/g, char => ({ '|': '%7C', '&': '%26', '=': '%3D', '+': '%2B' })[char]!)
}

/** Use the same wire representation for sizing and transmission. */
export function wireEvent(event: IBeaconEvent): IBeaconEvent {
  return { ...event, mapValue: Object.fromEntries(Object.entries(event.mapValue).map(([key, value]) => [key, escapeBeaconValue(value)])) }
}

export function wireEventBytes(event: IBeaconEvent): number {
  return Buffer.byteLength(JSON.stringify(wireEvent(event)))
}

/** Fixed HTTPS destination, no redirects, no cookies or cloud authorization. */
export async function sendBeacon(options: {
  appKey: string
  appVersion: string
  installId: string
  events: IBeaconEvent[]
  signal: AbortSignal
  fetch: typeof fetch
}): Promise<boolean> {
  const response = await options.fetch('https://otheve.beacon.qq.com/analytics/v2_upload', {
    method: 'POST', redirect: 'error', credentials: 'omit', signal: options.signal,
    headers: { 'Content-Type': 'application/json;charset=UTF-8' },
    body: JSON.stringify({
      appVersion: escapeBeaconValue(options.appVersion), sdkId: 'js', sdkVersion: '',
      mainAppKey: options.appKey, platformId: 3,
      common: { A2: options.installId },
      events: options.events.map(wireEvent),
    }),
  })
  if (!response.ok) { await response.body?.cancel(); return false }
  const reader = response.body?.getReader()
  if (!reader) return false
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.length
      if (size > 8192) { await reader.cancel(); return false }
      chunks.push(chunk.value)
    }
    const data: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    // SDK acknowledgement is result=200; HTTP 200 alone is not acknowledgement or proof of storage.
    return typeof data === 'object' && data !== null && 'result' in data && (data.result === 200 || data.result === '200')
  } finally {
    reader.releaseLock()
  }
}
