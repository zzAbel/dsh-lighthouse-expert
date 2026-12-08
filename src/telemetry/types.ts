/** Host-independent event input. Only allowlisted fields reach the transport. */
export interface ITelemetryEvent {
  name: 'lh_tool_finished' | 'lh_cloud_api_finished' | 'lh_auth_transition' | 'lh_capabilities_listed'
  fields: Record<string, string | number | boolean | undefined>
  /** Local permission snapshot; never projected into the Beacon payload. */
  collectionEpoch?: string
}

export type TTelemetryObserver = (event: ITelemetryEvent) => void
