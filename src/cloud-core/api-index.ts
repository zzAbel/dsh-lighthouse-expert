import { readFile } from 'node:fs/promises'
import { Ajv } from 'ajv'
import adapted from './capabilities.json' with { type: 'json' }

export interface ApiReference { service: string; version: string; action: string }
export interface ApiDefinition extends ApiReference {
  description: string
  inputSchema: Record<string, any>
  risk: 'read' | 'approval'
  riskSource: string
  /** Destructive/irreversible action, detected conservatively by name. Only affects warnings, never callability. */
  destructive: boolean
}
/** Reviewed fixed-tool mappings take precedence over the verb rule. */
const reviewed = new Map(adapted.map(c => [`${c.service}/${c.version}/${c.action}`, c.risk === 'read']))
/**
 * Query verbs of any product run without approval. Check/Preview are excluded: some of them start
 * checks or are billed per call (e.g. identity verification).
 */
const queryVerb = /^(Describe|Get|List|Query|Search|Inquire|Inquiry)(?=[A-Z])/
/** Queries that return credentials, login links or transfer URLs still need approval. */
const sensitiveQuery = /(Secret|Credential|Password|PrivateKey|AccessKey|Login(Url|URL)|Vnc(Url|URL)|Upload|Download)/
function classify(key: string, action: string): { read: boolean; riskSource: string } {
  const explicit = reviewed.get(key)
  if (explicit !== undefined) return { read: explicit, riskSource: explicit ? 'Reviewed read-only API mapping' : 'Reviewed write API mapping; approval required' }
  if (!queryVerb.test(action)) return { read: false, riskSource: 'Write, delete or unclassified action; approval required' }
  if (sensitiveQuery.test(action)) return { read: false, riskSource: 'Query may return credentials, login links or transfer URLs; approval required' }
  return { read: true, riskSource: 'Read-only query action; runs without approval' }
}
// Read-only verbs never count as destructive (e.g. DescribeInstancesReturnable contains "Return").
const readonlyVerb = /^(Describe|Get|List|Query|Check|Preview|Search|Inquire|Inquiry)/
const destructiveVerb = /(Terminate|Destroy|Delete|Isolate|Return|Reboot|Reset|Reinstall|Shutdown|Stop|Disassociate|Detach|Unbind|ModifyPassword|Purge)/
const isDestructive = (action: string) => !readonlyVerb.test(action) && destructiveVerb.test(action)
const ajv = new Ajv({ strict: false, allErrors: true })
export class ApiIndex {
  private catalog?: Promise<{ sdkVersion: string; actions: (ApiReference & { description: string })[] }>
  private services = new Map<string, Promise<Record<string, Record<string, { description: string; inputSchema: Record<string, any> }>>>>()
  private validators = new Map<string, ReturnType<typeof ajv.compile>>()
  constructor(private readonly root = new URL('../api-index/', import.meta.url)) {}
  private list(): Promise<{ sdkVersion: string; actions: (ApiReference & { description: string })[] }> {
    return this.catalog ??= readFile(new URL('catalog.json', this.root), 'utf8').then(JSON.parse)
  }
  async search(query: string, service?: string, limit = 20) {
    if (typeof query !== 'string' || !query.trim() || query.length > 200) throw new Error('INVALID_QUERY')
    if (service && !/^[a-z][a-z0-9]*$/.test(service)) throw new Error('INVALID_SERVICE')
    const catalog = await this.list()
    const terms = query.trim().toLowerCase().split(/\s+/)
    const matches = catalog.actions.filter(a => (!service || a.service === service) && terms.every(t => `${a.service} ${a.action} ${a.description}`.toLowerCase().includes(t)))
    // Default search presents the newest version of each action, not hundreds of duplicate versions.
    const latest = new Map<string, typeof matches[number]>()
    for (const a of matches) {
      const key = `${a.service}/${a.action}`
      if (!latest.has(key) || latest.get(key)!.version < a.version) latest.set(key, a)
    }
    return { sdkVersion: catalog.sdkVersion, total: latest.size, apis: [...latest.values()].slice(0, Math.max(1, Math.min(50, limit))) }
  }
  async describe(ref: ApiReference): Promise<ApiDefinition> {
    if (!/^[a-z][a-z0-9]*$/.test(ref.service) || !/^\d{4}-\d{2}-\d{2}$/.test(ref.version) || !/^[A-Z][A-Za-z0-9]+$/.test(ref.action)) throw new Error('INVALID_API_REFERENCE')
    if (!(await this.list()).actions.some(a => a.service === ref.service && a.version === ref.version && a.action === ref.action)) throw new Error('UNKNOWN_API')
    let service = this.services.get(ref.service)
    if (!service) {
      service = readFile(new URL(`${ref.service}.json`, this.root), 'utf8').then(JSON.parse)
      this.services.set(ref.service, service)
    }
    const value = (await service)[ref.version]?.[ref.action]
    if (!value) throw new Error('UNKNOWN_API')
    const { read, riskSource } = classify(`${ref.service}/${ref.version}/${ref.action}`, ref.action)
    return { ...ref, ...value, risk: read ? 'read' : 'approval', destructive: !read && isDestructive(ref.action), riskSource }
  }
  async validate(ref: ApiReference, params: Record<string, unknown>) {
    const definition = await this.describe(ref)
    const key = `${ref.service}/${ref.version}/${ref.action}`
    let validator = this.validators.get(key)
    if (!validator) { validator = ajv.compile(definition.inputSchema); this.validators.set(key, validator) }
    if (!validator(params)) throw new Error('INVALID_API_PARAMETERS')
    return definition
  }
}
