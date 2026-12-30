import { editorChat, editorDraft } from './editor-chat.js'
import type { ModelCall } from './editor-chat.js'
import { runCapability, type Saved } from './capability-run.js'
import { randomUUID } from 'node:crypto'
import { catalog, findUseCase, findModel, type Model } from '@wrightery/models'
import { AS_MEMORY, AS_TEXT, AS_TOOL, AUTH_PLACEMENTS, BEARER, BY_PERSON, CACHE_EVERY_CALLER, CACHE_LEVELS, CACHE_ORGANIZATION,
  CONTEXT_USES, DATABASE_ENGINES, MEMORY_ACTIVE, MEMORY_AUTHORS, MEMORY_CATEGORIES, MEMORY_DELETED, MEMORY_STATUSES,
  MEMORY_SUPERSEDED, NORMALIZE_STEPS, OUTPUT_FORMATS, OUTPUTS, PAGE_CONTENTS, PARAMETER_KINDS, PLATFORM_RECORD_TYPES,
  RUN_STATUSES, SEARCH_CATEGORIES, SEARCH_DEPTHS, STORAGE_ENGINES, SUBJECT_SCOPES, WEB_SEARCH_MODES, codes } from './catalog.js'
import { BAD, PROVENANCE, code, fields, list, maskUri, onOff, parameters, secret, text, word, words,
  type Check } from './capabilities.js'
import { ACTIVE, DISABLED, seal, unseal, usable, uuidPattern, type Sealed, owns, editable } from './credentials.js'
import { pageByChange, parsePage } from './paging.js'
import { allowed, badBody, condition, empty, invalid, json, missing, objectWith, validTags } from './responses.js'
import { hasRunner } from './runners/index.js'
import { modelFor, readChoices, readMemberChoices, searchService } from './settings.js'
import { lookup as reachSource } from './sources.js'
import type { Database } from './store.js'

// API 09. A Context is something an agent reads or consults while it works. Only rows written by this design
// (contextVersion 1) of these kinds are read; works, videos, files and every other record are never listed or changed.
export const CONTEXT_KINDS = ['Database', 'MCP', 'API', 'JavaScript', 'FileStorage', 'Sandbox', 'Library', 'Anthology',
  'Text', 'Prompt', 'Memory'] as const
type Kind = typeof CONTEXT_KINDS[number]
const isKind = (v: unknown): v is Kind => CONTEXT_KINDS.includes(v as Kind)
type Parameter = { name: string; required: number; kind: number; default?: string }
type Row = Record<string, unknown> & { id: string; organizationId: string; partitionKey: string; entityName: string
  entityType: Kind; contextVersion: number; ownedBy: string; createdBy: string; createdAt: string; updatedAt: string
  solutionId?: string; uriEncrypted?: Sealed; apiKeyEncrypted?: Sealed; configVersion?: number; cacheFlushedAt?: string
  name?: string; subjectScope?: number; _etag: string }
type Child = Record<string, unknown> & { id: string; organizationId: string; partitionKey: string; entityName: string
  contextVersion: number; ownerId: string; updatedAt: string; _etag: string }
type Input = Record<string, unknown> & { entityType: Kind; engine?: number; parameters?: Parameter[]; useCallerKey?: number
  sandboxId?: string; subjectScope?: number }

const CLONABLE: Kind[] = ['Database', 'MCP', 'API', 'JavaScript', 'FileStorage', 'Library', 'Text', 'Anthology', 'Prompt']
const QUERIES: Kind[] = ['Database', 'MCP', 'API']
// What each reference list may hold. A Library's files are sources; works are Articles, Books and Videos.
const REFERENCES: Partial<Record<Kind, Record<string, string[]>>> = {
  Library: { memberIds: ['File', 'Article', 'Book', 'Video'] },
  Anthology: { memberIds: ['Article', 'Book', 'Video'] },
  Prompt: { instructionContextIds: ['Text'],
    contextIds: ['Database', 'MCP', 'Sandbox', 'API', 'JavaScript', 'FileStorage', 'Library', 'Prompt'] },
}
const WORKS = ['Article', 'Book', 'Video']
// The settings that shape a cached result: changing one sets cacheFlushedAt, so older results are not used.
const SHAPING: Partial<Record<Kind, string[]>> = {
  API: ['postprocessJS', 'postprocessPrompt', 'postprocessSchema', 'postprocessModel', 'useCallerKey'],
  JavaScript: ['script', 'allowedHosts', 'postprocessPrompt', 'postprocessSchema', 'postprocessModel'],
  Sandbox: ['sandboxId', 'capability', 'parameters'],
  Prompt: ['name', 'description', 'instruction', 'instructionContextIds', 'defaultModel', 'webSearch', 'webSearchOptions',
    'plannedSearches', 'contextIds', 'maxToolRounds', 'parameters', 'outputFormat', 'outputSchema'],
}
const connects = (kind: Kind, engine: unknown) =>
  kind === 'MCP' || kind === 'API' || (kind === 'Database' || kind === 'FileStorage') && engine !== 0

const int = (min: number, max: number): Check => v => Number.isInteger(v) && (v as number) >= min && (v as number) <= max ? v : BAD
const id: Check = v => typeof v === 'string' && uuidPattern.test(v) ? v : BAD
// An object of the given fields; never empty, and holding the ones it needs.
const object = (checks: Record<string, Check>, needs: string[] = []): Check => v => {
  const out = fields(v, checks)
  return out && Object.keys(out).length && needs.every(n => n in out) ? out : BAD
}
const FIELD = /^[A-Za-z][A-Za-z0-9_]{0,63}$/
const fieldName: Check = v => typeof v === 'string' && FIELD.test(v) && !v.endsWith('Encrypted') && v !== 'partitionKey' ? v : BAD
const link: Check = v => {
  const t = text(2048)(v)
  return typeof t === 'string' && ['http:', 'https:'].includes(URL.parse(t)?.protocol ?? '') ? t : BAD
}
// A JSON Schema is kept as text and must be one JSON object.
const schema: Check = v => {
  const t = text(50000)(v)
  if (typeof t !== 'string') return BAD
  try {
    const parsed: unknown = JSON.parse(t)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? t : BAD
  } catch {
    return BAD
  }
}
// A model choice: a catalog model that does the work, or @default: and a text use case of the model settings (API 06).
const TEXT_USE_CASES = catalog.useCases.filter(u => !/^(image|audio|video)\./.test(u.needs)).map(u => u.key)
const doing = (work: string) => catalog.models.filter(m => m.does.includes(work))
const model = (work: string): Check => v => typeof v === 'string' && (doing(work).some(m => m.id === v) ||
  v.startsWith('@default:') && TEXT_USE_CASES.includes(v.slice(9))) ? v : BAD
const SLOT = /^\{([A-Za-z0-9_.-]{1,64})\}$/
const hours: Check = v => typeof v === 'string' ? SLOT.test(v) ? v : BAD : int(1, 8760)(v)
const DOMAIN = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/
const HOST = /^(\*\.)?(?=.*[a-z])[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/
const host: Check = v => {
  const h = typeof v === 'string' ? v.trim().toLowerCase() : ''
  return h.length <= 253 && HOST.test(h) ? h : BAD
}
const timeZone: Check = v => {
  if (typeof v !== 'string' || !v || v.length > 64) return BAD
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: v })
    return v
  } catch {
    return BAD
  }
}
// A FileStorage on engine 0 reads `{organizationId}/{keyTemplate}`: a relative path whose first folder is fixed and not
// one the platform writes itself, with {name} slots in the later segments.
const RESERVED = ['artifacts', 'workflows', 'agents', 'users', 'avatar', 'organization', 'documents', 'metering',
  'import-staging', 'context', 'note', 'runs', 'images', 'ideas', 'idea-searches', 'works', 'sources', 'vectors']
const SLOTS = /\{([A-Za-z_][A-Za-z0-9_]{0,63})\}/g
const keyTemplate: Check = v => {
  if (typeof v !== 'string' || !v || v.length > 256 || v.startsWith('/') || v.includes('..')) return BAD
  const segments = v.split('/')
  return segments.some(s => !s || s === '.' || !/^[A-Za-z0-9._{}-]+$/.test(s) || /[{}]/.test(s.replace(SLOTS, ''))) ||
    /[{}]/.test(segments[0]) || RESERVED.includes(segments[0].toLowerCase()) ? BAD : v
}

const match = object({ parameter: text(64), field: fieldName, normalize: list(code(codes(NORMALIZE_STEPS)), 5) },
  ['parameter', 'field'])
const fixedFilter = object({ field: fieldName, value: v => typeof v === 'number' ? Number.isFinite(v) ? v : BAD : text(500)(v) },
  ['field', 'value'])
const platformDatabase = object({ entityName: word(PLATFORM_RECORD_TYPES.map(t => t.entityName)), matches: list(match, 10),
  fixedFilters: list(fixedFilter, 10), fields: list(fieldName, 30), maxResults: int(1, 50) }, ['entityName', 'matches'])
const platformStorage = object({ keyTemplate, maxChars: int(500, 200000) }, ['keyTemplate'])
export const webSearchOptions = object({ service: v => typeof v === 'string' && doing('web-search').some(m => m.id === v) ? v : BAD,
  resultsPerSearch: int(1, 20), depth: code(codes(SEARCH_DEPTHS)), maxSearches: int(1, 20),
  category: code(codes(SEARCH_CATEGORIES)), publishedWithinHours: hours, excludeDomains: list(v => typeof v === 'string' &&
    DOMAIN.test(v) ? v : BAD, 100), pageContent: code(codes(PAGE_CONTENTS)), charsPerResult: int(200, 30000) })
const plannedSearch = object({ query: v => typeof v === 'string' && v.trim().length >= 3 && v.trim().length <= 300 ? v.trim() : BAD,
  resultsPerSearch: int(1, 20), category: code(codes(SEARCH_CATEGORIES)), publishedWithinHours: hours }, ['query'])
export const cacheRefreshAt = object({ time: v => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : BAD, timeZone },
  ['time', 'timeZone'])

const common: Record<string, Check> = { entityType: word([...CONTEXT_KINDS]), name: text(160), description: text(4000),
  tags: value => validTags(value) ? value : BAD,
  tagline: text(200), referenceUrl: link }
const connection: Record<string, Check> = { uri: secret(2048), authPlacement: code(codes(AUTH_PLACEMENTS)),
  authParameterName: text(120), apiKey: secret(8192) }
const cache: Record<string, Check> = { cacheLevel: code(codes(CACHE_LEVELS)), cacheMinutes: int(1, 525600), cacheRefreshAt }
const postprocess: Record<string, Check> = { postprocessPrompt: text(50000), postprocessSchema: schema,
  postprocessModel: model('content.generate') }
const output = code(codes(OUTPUTS))
const databaseEngine = code(codes(DATABASE_ENGINES)), storageEngine = code(codes(STORAGE_ENGINES))
const byKind: Record<Kind, (engine: unknown) => Record<string, Check>> = {
  Database: (e): Record<string, Check> => e === 0 ? { engine: databaseEngine, parameters, platformDatabase }
    : { engine: databaseEngine, parameters, ...connection, databaseName: text(128), tableName: text(128),
      recordSchema: text(50000), query: text(50000) },
  MCP: () => ({ ...connection, output }),
  API: () => ({ ...connection, httpMethod: word(['GET', 'POST']), useCallerKey: onOff, parameters, ...cache,
    postprocessJS: text(50000), ...postprocess, output }),
  JavaScript: () => ({ script: text(50000), allowedHosts: list(host, 20), parameters, ...cache, ...postprocess }),
  FileStorage: (e): Record<string, Check> => e === 0 ? { engine: storageEngine, parameters, platformStorage }
    : { engine: storageEngine, ...connection },
  Sandbox: () => ({ sandboxId: id, capability: v => typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(v) ? v : BAD,
    apiKey: secret(8192), parameters, ...cache }),
  Library: () => ({ memberIds: list(id, 200) }),
  Anthology: () => ({ memberIds: list(id, 200) }),
  Text: () => ({ content: text(50000) }),
  Prompt: () => ({ instruction: text(50000), instructionContextIds: list(id, 50), contextIds: list(id, 50),
    webSearch: code(codes(WEB_SEARCH_MODES)), webSearchOptions, plannedSearches: list(plannedSearch, 6),
    defaultModel: model('content.generate'), maxToolRounds: int(1, 8), outputFormat: code(codes(OUTPUT_FORMATS)),
    outputSchema: schema, parameters, ...cache }),
  Memory: () => ({ instruction: text(50000), subjectScope: code(codes(SUBJECT_SCOPES)), memoryModel: model('memory'),
    recallTranscript: onOff, allowAgentWrite: onOff, retentionMax: int(1, 100000) }),
}

const DATE = 3
const DAY = /^(\d{4}-\d{2}-\d{2}|@today(?:[+-]\d{1,5})?)$/i
// The whole record a create or save sends, checked against its kind and engine, or undefined.
function body(input: unknown): Input | undefined {
  const kind = (input as { entityType?: unknown } | null)?.entityType
  if (!isKind(kind)) return
  const out = fields(input, { ...common, ...byKind[kind]((input as { engine?: unknown }).engine) }) as Input | undefined
  if (!out || connects(kind, out.engine) && !('authPlacement' in out)) return
  const declared = new Map((out.parameters ?? []).map(p => [p.name, p]))
  if (kind === 'API' && declared.has('responsePage') ||
      out.parameters?.some(p => p.kind === DATE && p.default !== undefined && !DAY.test(p.default))) return
  const records = out.platformDatabase as { entityName: string; matches: { parameter: string }[]
    fixedFilters?: { field: string; value: unknown }[] } | undefined
  if (records && (records.matches.some(m => !declared.has(m.parameter)) || records.entityName === 'Data' &&
      !records.fixedFilters?.some(f => f.field === 'entityType' && typeof f.value === 'string'))) return
  const files = out.platformStorage as { keyTemplate: string } | undefined
  if (files && [...files.keyTemplate.matchAll(SLOTS)].some(([, name]) => declared.get(name)?.required !== 1)) return
  const searches = [out.webSearchOptions, ...(out.plannedSearches as unknown[] ?? [])] as ({ publishedWithinHours?: unknown } | undefined)[]
  if (searches.some(s => typeof s?.publishedWithinHours === 'string' && !declared.has(SLOT.exec(s.publishedWithinHours)![1])))
    return
  // The caller's own key: no stored key, Bearer, and never a result shared beyond the member.
  if (out.useCallerKey === 1 && (typeof out.apiKey === 'string' || out.authPlacement !== BEARER ||
      out.cacheLevel === CACHE_EVERY_CALLER || out.cacheLevel === CACHE_ORGANIZATION)) return
  return out
}

// With useCallerKey the address is this installation's own Platform API path built for it.
function callerKeyPath(uri: string, origin: string) {
  const url = URL.parse(uri)
  return !!url && url.origin === origin && !url.username && !url.password && url.pathname.startsWith('/api/v1/social/')
}

// A sandbox is a member's own boat.dev machine; another member's is never offered or accepted.
type Sandbox = { id: string; organizationId: string; partitionKey: string; entityName: string; ownedBy?: string
  url?: unknown; name?: unknown; createdAt?: string }
function sandboxName(row: Sandbox) {
  if (typeof row.url !== 'string') return
  const url = URL.parse(row.url.trim())
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash ||
      !/^[a-z0-9-]+\.on\.boat\.dev$/i.test(url.hostname) || url.pathname.replace(/\/+$/, '').replace(/\/(api\/)?v1$/, ''))
    return
  return typeof row.name === 'string' && row.name.trim() ? row.name.trim() : url.hostname.split('.')[0].toLowerCase()
}

const canonical = (v: unknown): unknown => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object'
  ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : 1).map(([k, x]) => [k, canonical(x)])) : v
const differs = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) !== JSON.stringify(canonical(b))
// Everything except stamps, chrome, provenance and secrets can change what a context returns.
const NOT_SETTINGS = new Set(['id', 'partitionKey', 'organizationId', 'entityName', 'contextVersion', 'solutionId', 'createdAt',
  'createdBy', 'updatedAt', 'updatedBy', 'ownedBy', 'tagline', 'referenceUrl', 'configVersion', 'cacheFlushedAt',
  'uriEncrypted', 'apiKeyEncrypted', ...PROVENANCE])
const settingsOf = (row: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(row).filter(([k]) => !k.startsWith('_') && !NOT_SETTINGS.has(k)))

const hidden = new Set(['partitionKey', 'solutionId', 'contextVersion', 'uriEncrypted', 'apiKeyEncrypted'])
const childHidden = new Set(['partitionKey', 'solutionId', 'contextVersion', 'embedding', 'embeddingModel', 'embeddingDimensions'])
const strip = (row: Record<string, unknown>, hide: Set<string>) =>
  Object.fromEntries(Object.entries(row).filter(([k]) => !k.startsWith('_') && !hide.has(k)))
const SUFFIX = ' - [Cloned]'
const cloneName = (name?: string) => name ? name.slice(0, 160 - SUFFIX.length).trimEnd() + SUFFIX : '[Cloned]'
const option = ({ id: model, does: _, ...rest }: Model) => ({ model, ...rest })
const userName = (r: Record<string, unknown>) => [r.displayName, [r.firstName, r.lastName].filter(Boolean).join(' '), r.email, r.id]
  .find(v => typeof v === 'string' && v.trim()) as string
type Arg = { name: string; value: string | string[] | number | number[] }

export function contexts(db: Database, organizationId: string, userId: string, solutionId: string | undefined,
  runsOrganization: () => Promise<boolean>, call: ModelCall) {
  const org = organizationId, key = db.encryptionKey
  let running: Promise<boolean> | undefined
  const runsIt = () => running ??= runsOrganization()
  const app = solutionId ? 'c.solutionId = @app' : 'NOT IS_DEFINED(c.solutionId)'
  const base: Arg[] = [{ name: '@org', value: org }, ...(solutionId ? [{ name: '@app', value: solutionId }] : [])]
  const query = async <T>(text: string, args: Arg[] = []) =>
    (await db.data.items.query<T>({ query: text, parameters: [...base, ...args] }, { partitionKey: org }).fetchAll()).resources
  const read = async <T extends object>(id: string) => (await db.data.item(id, org).read<T>()).resource
  const now = () => new Date().toISOString()
  const stamps = () => {
    const at = now()
    return { createdAt: at, updatedAt: at, createdBy: userId, updatedBy: userId, ownedBy: userId }
  }
  const scope = () => ({ where: ["c.entityName = 'Context'", 'c.contextVersion = 1', 'c.organizationId = @org',
    'c.partitionKey = @org', 'ARRAY_CONTAINS(@kinds, c.entityType)', app],
  args: [{ name: '@kinds', value: [...CONTEXT_KINDS] }] as Arg[] })
  const isContext = (row: Row | undefined, id: string): row is Row => !!row && row.id === id && row.organizationId === org &&
    row.partitionKey === org && row.entityName === 'Context' && row.contextVersion === 1 && row.solutionId === solutionId &&
    isKind(row.entityType)
  async function lookup(id: string) {
    const row = await read<Row>(id)
    if (isContext(row, id) && (row.ownedBy === userId || await runsIt())) return row
  }
  // The kind of a record the member may reference: a context they reach, their own work, or a source of the library.
  async function reach(id: string) {
    const row = await read<Row & { draftVersion?: number }>(id)
    if (!row || row.id !== id || row.organizationId !== org || row.partitionKey !== org) return
    if (row.entityName === 'Context' && row.contextVersion === 1)
      return isContext(row, id) && (row.ownedBy === userId || await runsIt()) ? row.entityType : undefined
    if (row.entityName === 'Context' && row.draftVersion === 1 && WORKS.includes(row.entityType) &&
        row.solutionId === solutionId && row.createdBy === userId && !('garbageBinAt' in row)) return row.entityType
    if (row.entityName === 'Source' && await reachSource(db, { organizationId: org, createdBy: userId, solutionId }, id))
      return 'File'
  }
  // The first reference list that adds an ID it may not hold. IDs already stored stay without a check.
  async function references(input: Input, row?: Row) {
    for (const [field, kinds] of Object.entries(REFERENCES[input.entityType] ?? {})) {
      const ids = input[field] as string[] | undefined
      if (!ids) continue
      const stored = new Set(row?.entityType === input.entityType ? (row[field] as string[] | undefined) ?? [] : [])
      if (row && ids.includes(row.id)) return field
      const added = await Promise.all(ids.filter(i => !stored.has(i)).map(reach))
      if (added.some(k => !k || !kinds.includes(k))) return field
    }
  }
  async function ownSandbox(id: string) {
    const row = await read<Sandbox>(id)
    return !!row && row.id === id && row.organizationId === org && row.partitionKey === org && row.entityName === 'Sandbox' &&
      row.ownedBy === userId && !!sandboxName(row)
  }
  function secrets(input: Input, row?: Row) {
    const out: { uriEncrypted?: Sealed; apiKeyEncrypted?: Sealed } = {}
    const uri = input.uri, apiKey = input.apiKey
    const hasUri = connects(input.entityType, input.engine)
    if (hasUri && (uri === undefined ? row?.uriEncrypted : uri !== null)) {
      const stored = row?.uriEncrypted && unseal(row.uriEncrypted, key)
      if (typeof uri !== 'string' || stored && uri === maskUri(stored)) out.uriEncrypted = row!.uriEncrypted
      else if (uri.includes('****')) return
      else out.uriEncrypted = seal(uri, key)
    }
    const hasKey = input.entityType === 'Sandbox' || hasUri && input.useCallerKey !== 1
    if (hasKey && (apiKey === undefined ? row?.apiKeyEncrypted : apiKey !== null))
      out.apiKeyEncrypted = typeof apiKey === 'string' ? seal(apiKey, key) : row!.apiKeyEncrypted
    return out
  }
  const record = (input: Input) => {
    const { uri: _uri, apiKey: _key, ...rest } = input
    return rest
  }
  const sameSecret = (a?: Sealed, b?: Sealed) => a === b || !!a && !!b && unseal(a, key) === unseal(b, key)
  function present(row: Row, memoryCount?: number) {
    const out = strip(row, hidden)
    if (row.uriEncrypted) out.uri = maskUri(unseal(row.uriEncrypted, key))
    out.hasApiKey = row.apiKeyEncrypted ? 1 : -1
    if (memoryCount !== undefined) out.memoryCount = memoryCount
    out.editable = editable(row, userId)
    return out
  }
  const items = (owner: string, extra = '') => `FROM c WHERE c.organizationId = @org AND c.entityName = 'MemoryItem'
    AND c.contextVersion = 1 AND c.ownerId = @owner${extra}`
  const countActive = async (owner: string) =>
    (await query<number>(`SELECT VALUE COUNT(1) ${items(owner, ' AND c.status = 1')}`, [{ name: '@owner', value: owner }]))[0] ?? 0
  const listRows = async (rows: Row[]) => Promise.all(rows.map(async r =>
    present(r, r.entityType === 'Memory' ? await countActive(r.id) : undefined)))
  const holdsItems = async (owner: string) =>
    (await query<string>(`SELECT TOP 1 VALUE c.id ${items(owner)}`, [{ name: '@owner', value: owner }])).length > 0

  // Validation that reads other records: references, the sandbox, the caller-key path, and the Memory rule.
  async function refusal(input: Input, origin: string, sealed: { uriEncrypted?: Sealed }, row?: Row) {
    const field = await references(input, row)
    if (field) return json({ error: 'invalid-reference', field }, 400)
    if (input.sandboxId && (row?.entityType !== 'Sandbox' || row.sandboxId !== input.sandboxId) &&
        !await ownSandbox(input.sandboxId)) return json({ error: 'unknown-sandbox' }, 400)
    if (input.useCallerKey === 1 && sealed.uriEncrypted && !callerKeyPath(unseal(sealed.uriEncrypted, key), origin))
      return json({ error: 'caller-key-endpoint' }, 400)
    if (row?.entityType === 'Memory' && (input.entityType !== 'Memory' ||
        (input.subjectScope ?? 0) !== (row.subjectScope ?? 0)) && await holdsItems(row.id))
      return json({ error: 'memory-not-empty' }, 409)
  }

  // Library and Anthology may reference records outside the editable Context list.
  // Mirror reach() without selecting files, credentials or the work's content.
  async function referencePage(params: URLSearchParams) {
    for (const name of params.keys())
      if (!['limit', 'after', 'q', 'kinds', 'ids'].includes(name) || params.getAll(name).length !== 1) return invalid()
    const f = parsePage(params, 50)
    if (typeof f === 'string') return json({ error: f }, 400)
    const kinds = params.get('kinds')?.split(',') ?? [...WORKS, 'File']
    if (kinds.some(k => !WORKS.includes(k) && k !== 'File')) return json({ error: 'invalid-kinds' }, 400)
    const ids = params.get('ids')?.split(',')
    if (ids && (ids.length > 50 || ids.some(id => !uuidPattern.test(id)) || f.time)) return invalid()
    const workKinds = WORKS.filter(k => kinds.includes(k))
    const args: Arg[] = [{ name: '@me', value: userId }]
    const choices: string[] = []
    if (workKinds.length) {
      choices.push("(c.entityName = 'Context' AND c.draftVersion = 1 AND c.createdBy = @me AND ARRAY_CONTAINS(@works, c.entityType))")
      args.push({ name: '@works', value: workKinds })
    }
    if (kinds.includes('File')) choices.push(`(c.entityName = 'Source' AND c.sourceVersion = 1
      AND (c.status != 2 OR c.createdBy = @me))`)
    const where = ['c.organizationId = @org', 'c.partitionKey = @org', app, 'NOT IS_DEFINED(c.garbageBinAt)',
      '(' + choices.join(' OR ') + ')']
    const q = params.get('q')?.trim().slice(0, 200)
    if (q) {
      where.push('(CONTAINS(c.name, @q, true) OR CONTAINS(c.title, @q, true) OR CONTAINS(c.description, @q, true))')
      args.push({ name: '@q', value: q })
    }
    const projection = 'c.id, c.entityName, c.entityType, c.name, c.title, c.description, c.tagline, c.updatedAt'
    type Reference = { id: string; updatedAt: string; entityType: string; entityName: string; name?: string
      title?: string; description?: string; tagline?: string }
    const present = (r: Reference) => ({ id: r.id, name: r.name ?? r.title ?? '',
      entityType: r.entityName === 'Source' ? 'File' : r.entityType, description: r.description, tagline: r.tagline })
    if (ids) {
      const rows = await query<Reference>(`SELECT ${projection} FROM c WHERE ${where.join(' AND ')} AND ARRAY_CONTAINS(@ids, c.id)`,
        [...args, { name: '@ids', value: ids }])
      const found = new Map(rows.map(r => [r.id, present(r)]))
      return json({ contexts: [...new Set(ids)].flatMap(id => found.get(id) ?? []), next: null })
    }
    where.push('IS_STRING(c.updatedAt)')
    const page = await pageByChange<Reference>(db, org, f, where, [...base, ...args], projection)
    return json({ contexts: page.rows.map(present), next: page.next })
  }

  async function page(params: URLSearchParams) {
    for (const name of params.keys())
      if (!['limit', 'after', 'q', 'kinds', 'ids'].includes(name) || params.getAll(name).length !== 1) return invalid()
    const f = parsePage(params, 50)
    if (typeof f === 'string') return json({ error: f }, 400)
    const { where, args } = scope()
    if (!await runsIt()) {
      where.push('c.ownedBy = @me')
      args.push({ name: '@me', value: userId })
    }
    const kinds = params.get('kinds')?.split(',').map(k => k.trim()).filter(Boolean)
    if (kinds?.some(k => !isKind(k))) return json({ error: 'invalid-kinds' }, 400)
    if (kinds?.length) {
      where.push('ARRAY_CONTAINS(@only, c.entityType)')
      args.push({ name: '@only', value: kinds })
    }
    const idsParam = params.get('ids')
    if (idsParam !== null) {
      const ids = idsParam.split(',').map(i => i.trim().toLowerCase()).filter(Boolean)
      if (!ids.length || ids.length > 50 || ids.some(i => !uuidPattern.test(i))) return json({ error: 'invalid-ids' }, 400)
      const rows = await query<Row>(`SELECT * FROM c WHERE ${where.join(' AND ')} AND ARRAY_CONTAINS(@ids, c.id)`,
        [...args, { name: '@ids', value: ids }])
      const byId = new Map(rows.map(r => [r.id, r]))
      return json({ contexts: await listRows([...new Set(ids)].flatMap(i => byId.has(i) ? [byId.get(i)!] : [])), next: null })
    }
    const q = params.get('q')?.trim().slice(0, 200) ?? ''
    const terms = words(q)
    if (q && !terms.length) return json({ contexts: [], next: null })
    terms.forEach((term, i) => {
      where.push(`(CONTAINS(c.name, @w${i}, true) OR CONTAINS(c.description, @w${i}, true) OR EXISTS(SELECT VALUE t FROM t IN c.tags WHERE CONTAINS(t, @w${i}, true)))`)
      args.push({ name: `@w${i}`, value: term })
    })
    const result = await pageByChange<Row>(db, org, f, where, [...base, ...args])
    return json({ contexts: await listRows(result.rows), next: result.next })
  }

  // The choices a context form offers. Each list is read for the caller; any that can't be read fails the whole read.
  async function options() {
    try {
      const [choices, own, sandboxes] = await Promise.all([readChoices(db.settings, org), readMemberChoices(db.settings, org, userId), query<Sandbox>(
        "SELECT * FROM c WHERE c.organizationId = @org AND c.entityName = 'Sandbox' AND c.ownedBy = @me",
        [{ name: '@me', value: userId }])])
      const follow = TEXT_USE_CASES.map(k => {
        const useCase = findUseCase(k)!, current = findModel(modelFor(k, choices))
        return { model: '@default:' + k, name: useCase.title, maker: 'Wrightery',
          summary: `Uses the model the organization chose for ${useCase.title}${current ? `, now ${current.name}` : ''}.` }
      })
      const writing = [...doing('content.generate').map(option), ...follow]
      // Genders tell the Agent form it may ask for one (an API that stores it); older APIs leave the field out.
      return json({ genders: [{ value: 'woman', label: 'Woman' }, { value: 'man', label: 'Man' }, { value: 'nonbinary', label: 'Non-binary' }],
        authPlacements: AUTH_PLACEMENTS, parameterKinds: PARAMETER_KINDS,
        databaseEngines: DATABASE_ENGINES.map(e => ({ ...e, canQuery: e.code === 0 || hasRunner(e.code) ? 1 : -1 })),
        storageEngines: STORAGE_ENGINES, platformRecordTypes: PLATFORM_RECORD_TYPES, normalizeSteps: NORMALIZE_STEPS,
        outputs: OUTPUTS, cacheLevels: CACHE_LEVELS, webSearchModes: WEB_SEARCH_MODES, searchDepths: SEARCH_DEPTHS,
        searchCategories: SEARCH_CATEGORIES, pageContents: PAGE_CONTENTS, outputFormats: OUTPUT_FORMATS,
        subjectScopes: SUBJECT_SCOPES, memoryCategories: MEMORY_CATEGORIES, memoryStatuses: MEMORY_STATUSES,
        memoryAuthors: MEMORY_AUTHORS, runStatuses: RUN_STATUSES, uses: CONTEXT_USES,
        models: { defaultModel: writing, postprocessModel: writing, memoryModel: [...doing('memory').map(option), ...follow] },
        webSearchServices: doing('web-search').map(option), webSearchDefaults: { service: searchService(own, choices) },
        sandboxes: sandboxes.flatMap(s => {
          const name = sandboxName(s)
          return name ? [{ id: s.id, name, createdAt: s.createdAt }] : []
        }).sort((a, b) => (a.createdAt ?? '') < (b.createdAt ?? '') ? -1 : 1).map(({ id, name }) => ({ id, name })) })
    } catch {
      return json({ error: 'options-unavailable' }, 503)
    }
  }

  async function create(req: Request) {
    const input = body(await req.json().catch(() => null))
    if (!input) return badBody()
    const sealed = secrets(input)
    if (!sealed) return json({ error: 'masked-uri' }, 400)
    const refused = await refusal(input, new URL(req.url).origin, sealed)
    if (refused) return refused
    const row = { id: randomUUID(), partitionKey: org, organizationId: org, entityName: 'Context', contextVersion: 1,
      ...(solutionId ? { solutionId } : {}), ...record(input), ...sealed, configVersion: 1, ...stamps() }
    const { resource } = await db.data.items.create(row)
    return json({ context: present(resource as unknown as Row) }, 201)
  }

  async function save(req: Request, row: Row) {
    const input = body(await req.json().catch(() => null))
    if (!input) return badBody()
    const sealed = secrets(input, row)
    if (!sealed) return json({ error: 'masked-uri' }, 400)
    const refused = await refusal(input, new URL(req.url).origin, sealed, row)
    if (refused) return refused
    // A save replaces every field. Who made and owns the context, and an import's provenance, never change.
    const { id, partitionKey, organizationId: o, entityName, contextVersion, createdAt, createdBy, ownedBy } = row
    const provenance = Object.fromEntries(PROVENANCE.flatMap(f => row[f] === undefined ? [] : [[f, row[f]]]))
    const settings = record(input)
    const changed = differs(settingsOf(row), settingsOf(settings)) || !sameSecret(row.uriEncrypted, sealed.uriEncrypted) ||
      !sameSecret(row.apiKeyEncrypted, sealed.apiKeyEncrypted)
    const shaping = SHAPING[input.entityType]
    const flushed = shaping && (shaping.some(f => differs(row[f], settings[f])) ? now() : row.cacheFlushedAt)
    const next = { id, partitionKey, organizationId: o, entityName, contextVersion, ...provenance,
      ...(solutionId ? { solutionId } : {}), ...settings, ...sealed,
      configVersion: (row.configVersion ?? 1) + (changed ? 1 : 0), ...(flushed ? { cacheFlushedAt: flushed } : {}),
      createdAt, createdBy, ownedBy, updatedAt: now(), updatedBy: userId }
    const { resource } = await db.data.item(id, org).replace(next, condition(row))
    return json({ context: present(resource as unknown as Row) })
  }

  // Deleting a context also deletes its memory items and saved queries, after the context itself is gone.
  async function remove(row: Row) {
    await db.data.item(row.id, org).delete(condition(row))
    const children = await query<string>(`SELECT VALUE c.id FROM c WHERE c.organizationId = @org AND c.ownerId = @owner
      AND c.contextVersion = 1 AND (c.entityName = 'MemoryItem' OR c.entityName = 'SavedQuery')`,
    [{ name: '@owner', value: row.id }])
    for (let i = 0; i < children.length; i += 20)
      await Promise.all(children.slice(i, i + 20).map(c => db.data.item(c, org).delete().catch((error: { code?: number }) => {
        if (error.code !== 404) throw error
      })))
    return empty()
  }

  const savedQueriesOf = (owner: string) => query<Child>(`SELECT * FROM c WHERE c.organizationId = @org
    AND c.entityName = 'SavedQuery' AND c.contextVersion = 1 AND c.ownerId = @owner`, [{ name: '@owner', value: owner }])

  // A copy owned by the caller in the same application: settings, secrets (sealed again here), references and saved
  // queries, at configVersion 1 and with no import record.
  async function clone(req: Request, row: Row) {
    const raw = (await req.text()).trim()
    if (raw && raw !== '{}') return badBody()
    if (!CLONABLE.includes(row.entityType)) return json({ error: 'not-clonable' }, 400)
    const skip = new Set(['id', 'name', 'configVersion', 'cacheFlushedAt', 'uriEncrypted', 'apiKeyEncrypted', 'createdAt',
      'createdBy', 'updatedAt', 'updatedBy', 'ownedBy', ...PROVENANCE])
    const reseal = (field?: Sealed) => field && seal(unseal(field, key), key)
    const copy = { ...Object.fromEntries(Object.entries(row).filter(([k]) => !k.startsWith('_') && !skip.has(k))),
      id: randomUUID(), name: cloneName(row.name), ...(row.uriEncrypted ? { uriEncrypted: reseal(row.uriEncrypted) } : {}),
      ...(row.apiKeyEncrypted ? { apiKeyEncrypted: reseal(row.apiKeyEncrypted) } : {}), configVersion: 1, ...stamps() }
    const { resource } = await db.data.items.create(copy)
    const queries = QUERIES.includes(row.entityType) ? await savedQueriesOf(row.id) : []
    for (const q of queries)
      await db.data.items.create({ id: randomUUID(), partitionKey: org, organizationId: org, entityName: 'SavedQuery',
        contextVersion: 1, ...(solutionId ? { solutionId } : {}), ownerId: copy.id, name: q.name,
        ...(q.prompt === undefined ? {} : { prompt: q.prompt }), query: q.query, ...stamps() })
    return json({ context: present(resource as unknown as Row), savedQueriesCopied: queries.length }, 201)
  }

  // "Is anything using this?": the agents the caller can see and the Prompts they reach that list the context.
  async function users(row: Row) {
    const at = [{ name: '@id', value: row.id }]
    type Agent = { id: string; name?: string; tagline?: string; status?: unknown; avatar?: string; updatedAt?: string
      contextIds?: string[]; instructionContextIds?: string[]; memories?: { contextId?: string }[]; agentType?: string
      ownedBy?: string; createdBy?: string }
    const [agents, prompts, running] = await Promise.all([query<Agent>(`SELECT c.id, c.name, c.tagline, c.status, c.avatar,
      c.updatedAt, c.contextIds, c.instructionContextIds, c.memories, c.agentType, c.ownedBy, c.createdBy FROM c
      WHERE c.organizationId = @org AND c.entityName = 'Member' AND c.entityType = 'Agent' AND NOT IS_DEFINED(c.garbageBinAt)
      AND ${app} AND (ARRAY_CONTAINS(c.contextIds, @id) OR ARRAY_CONTAINS(c.instructionContextIds, @id)
      OR ARRAY_CONTAINS(c.memories, { "contextId": @id }, true))`, at),
    query<Row>(`SELECT c.id, c.name, c.ownedBy, c.contextIds, c.instructionContextIds FROM c WHERE ${scope().where.join(' AND ')}
      AND c.entityType = 'Prompt' AND (ARRAY_CONTAINS(c.contextIds, @id) OR ARRAY_CONTAINS(c.instructionContextIds, @id))`,
    [...scope().args, ...at]), runsIt()])
    const uses = (r: Record<string, unknown>) => [
      ...(r.contextIds as string[] | undefined)?.includes(row.id) ? [AS_TOOL] : [],
      ...(r.instructionContextIds as string[] | undefined)?.includes(row.id) ? [AS_TEXT] : [],
      ...(r.memories as { contextId?: string }[] | undefined)?.some(m => m?.contextId === row.id) ? [AS_MEMORY] : []]
    // A personal agent is its owner's alone; a member who manages nothing sees the agents they own.
    const visible = (a: Agent) => {
      const owner = a.ownedBy ?? a.createdBy
      return owner === userId || a.agentType !== 'User' && running
    }
    return json({
      agents: agents.filter(visible).sort((a, b) => (b.updatedAt ?? '') < (a.updatedAt ?? '') ? -1 : 1)
        .map(a => Object.fromEntries(Object.entries({ id: a.id, name: a.name, tagline: a.tagline,
          status: usable(a.status) ? ACTIVE : DISABLED, avatar: a.avatar, updatedAt: a.updatedAt, uses: uses(a) })
          .filter(([, v]) => v !== undefined))),
      prompts: prompts.filter(p => running || p.ownedBy === userId)
        .map(p => ({ id: p.id, ...(p.name === undefined ? {} : { name: p.name }), uses: uses(p) })),
    })
  }

  // A Memory's items. A person adds an item every subject reads; a delete only retires it.
  async function memory(req: Request, row: Row, itemId?: string) {
    if (row.entityType !== 'Memory') return missing()
    const method = req.method
    const params = new URL(req.url).searchParams
    if (!itemId) {
      if (method === 'GET') return memoryPage(row, params)
      if (method !== 'POST') return allowed('GET, POST')
      const input = fields(await req.json().catch(() => null), { content: text(4000),
        category: code(codes(MEMORY_CATEGORIES)), salience: v => typeof v === 'number' && v >= 0 && v <= 1 ? v : BAD })
      if (!input?.content) return badBody()
      const s = stamps()
      const item = { id: randomUUID(), partitionKey: org, organizationId: org, entityName: 'MemoryItem', contextVersion: 1,
        ...(solutionId ? { solutionId } : {}), ownerId: row.id, subjectKey: '*', ...input, status: MEMORY_ACTIVE,
        authoredBy: BY_PERSON, validFrom: s.createdAt, ...s }
      const { resource } = await db.data.items.create(item)
      return json({ item: strip(resource as unknown as Child, childHidden) }, 201)
    }
    const item = await child('MemoryItem', itemId, row.id)
    if (!item) return missing()
    const at = now()
    if (method === 'DELETE') {
      const next = item.status === MEMORY_DELETED ? item
        : (await db.data.item(item.id, org).replace({ ...item, status: MEMORY_DELETED, validTo: at, updatedAt: at,
          updatedBy: userId }, condition(item))).resource as unknown as Child
      return json({ item: strip(next, childHidden) })
    }
    if (method !== 'PATCH') return allowed('PATCH, DELETE')
    const input = fields(await req.json().catch(() => null), { content: text(4000), category: code(codes(MEMORY_CATEGORIES)),
      salience: v => typeof v === 'number' && v >= 0 && v <= 1 ? v : BAD, locked: onOff, status: code(new Set([MEMORY_ACTIVE])) })
    if (!input || !Object.keys(input).length) return badBody()
    const next: Record<string, unknown> = { ...item, ...input, ...('content' in input ? { authoredBy: BY_PERSON } : {}),
      updatedAt: at, updatedBy: userId }
    if (input.status === MEMORY_ACTIVE && item.status !== MEMORY_ACTIVE) {
      delete next.validTo
      delete next.supersededById
      // A brief slot holds one active item per subject: the restored one supersedes the current one.
      if (typeof item.key === 'string') for (const other of await query<Child>(`SELECT * ${items(row.id, ` AND c.status = 1
          AND c.subjectKey = @subject AND c.key = @key`)}`, [{ name: '@owner', value: row.id },
        { name: '@subject', value: item.subjectKey as string }, { name: '@key', value: item.key }]))
        await db.data.item(other.id, org).replace({ ...other, status: MEMORY_SUPERSEDED, supersededById: item.id, validTo: at,
          updatedAt: at, updatedBy: userId }, condition(other))
    }
    const { resource } = await db.data.item(item.id, org).replace(next, condition(item))
    return json({ item: strip(resource as unknown as Child, childHidden) })
  }

  async function memoryPage(row: Row, params: URLSearchParams) {
    for (const name of params.keys())
      if (!['limit', 'after', 'status', 'authoredBy', 'agent', 'person'].includes(name) || params.getAll(name).length !== 1)
        return invalid()
    const f = parsePage(params, 50)
    if (typeof f === 'string') return json({ error: f }, 400)
    const numbers = (value: string | null, allowed: Set<number>) => value === null ? undefined : value.split(',').map(v =>
      /^-?\d+$/.test(v.trim()) && allowed.has(Number(v)) ? Number(v) : NaN)
    const statuses = numbers(params.get('status'), codes(MEMORY_STATUSES)) ?? [MEMORY_ACTIVE]
    const by = numbers(params.get('authoredBy'), codes(MEMORY_AUTHORS))
    const subject = (v: string | null) => v === null || v === '*' || uuidPattern.test(v)
    const agent = params.get('agent'), person = params.get('person')
    if (statuses.some(Number.isNaN) || new Set(statuses).size !== statuses.length || by && (by.length !== 1 ||
        Number.isNaN(by[0])) || !subject(agent) || !subject(person)) return invalid()
    const where = ["c.entityName = 'MemoryItem'", 'c.contextVersion = 1', 'c.organizationId = @org', 'c.ownerId = @owner',
      'ARRAY_CONTAINS(@statuses, c.status)']
    const args: Arg[] = [...base, { name: '@owner', value: row.id }, { name: '@statuses', value: statuses }]
    if (by) {
      where.push('c.authoredBy = @by')
      args.push({ name: '@by', value: by[0] })
    }
    // agent and person narrow by the subject key, whose shape follows the Memory's scope.
    const scopeOf = row.subjectScope ?? 0
    const narrow = (clause: string, value: string) => {
      where.push(clause)
      args.push({ name: '@subject', value })
    }
    if (agent === '*' || person === '*') narrow('c.subjectKey = @subject', '*')
    else if (scopeOf === 0 && agent && person) narrow('c.subjectKey = @subject', `${agent}:${person}`)
    else if (scopeOf === 0 && agent) narrow('STARTSWITH(c.subjectKey, @subject)', agent + ':')
    else if (scopeOf === 0 && person) narrow('ENDSWITH(c.subjectKey, @subject)', ':' + person)
    else if (scopeOf === 2 && agent) narrow('c.subjectKey = @subject', agent)
    else if (scopeOf === 1 && person) narrow('c.subjectKey = @subject', person)
    const result = await pageByChange<Child>(db, org, f, where, args)
    const out: Record<string, unknown> = { items: result.rows.map(r => strip(r, childHidden)), next: result.next,
      subjectScope: scopeOf }
    if (!f.time) {
      // The first page names the subjects: the organization's agents and people.
      const people = await query<Record<string, unknown> & { id: string; entityName: string; entityType?: string }>(
        `SELECT c.id, c.entityName, c.entityType, c.name, c.displayName, c.firstName, c.lastName, c.email FROM c
        WHERE c.organizationId = @org AND NOT IS_DEFINED(c.garbageBinAt) AND (c.entityName = 'User'
        OR (c.entityName = 'Member' AND (c.entityType = 'User' OR c.entityType = 'Agent')))`)
      const agentRow = (r: { entityName: string; entityType?: string }) => r.entityName === 'Member' && r.entityType === 'Agent'
      out.agentNames = Object.fromEntries(people.filter(agentRow).map(r => [r.id, typeof r.name === 'string' && r.name ? r.name : r.id]))
      out.userNames = Object.fromEntries(people.filter(r => !agentRow(r)).map(r => [r.id, userName(r)]))
    }
    return json(out)
  }

  async function child(entityName: string, childId: string, owner: string) {
    const r = await read<Child>(childId)
    if (r && r.id === childId && r.organizationId === org && r.partitionKey === org && r.entityName === entityName &&
        r.contextVersion === 1 && r.ownerId === owner) return r
  }

  // Drafts a member keeps beside a Database, MCP or API context. A run never reads them.
  async function savedQueries(req: Request, row: Row, queryId?: string) {
    if (!QUERIES.includes(row.entityType)) return missing()
    const method = req.method
    const params = new URL(req.url).searchParams
    const input = async () => {
      const out = fields(await req.json().catch(() => null), { name: text(120), prompt: text(2000), query: text(50000) })
      return out?.name && out.query ? out : undefined
    }
    if (!queryId) {
      if (method === 'GET') {
        for (const name of params.keys())
          if (!['limit', 'after'].includes(name) || params.getAll(name).length !== 1) return invalid()
        const f = parsePage(params, 50)
        if (typeof f === 'string') return json({ error: f }, 400)
        const result = await pageByChange<Child>(db, org, f, ["c.entityName = 'SavedQuery'", 'c.contextVersion = 1',
          'c.organizationId = @org', 'c.ownerId = @owner'], [...base, { name: '@owner', value: row.id }])
        return json({ savedQueries: result.rows.map(r => strip(r, childHidden)), next: result.next })
      }
      if (method !== 'POST') return allowed('GET, POST')
      const fieldsIn = await input()
      if (!fieldsIn) return badBody()
      const { resource } = await db.data.items.create({ id: randomUUID(), partitionKey: org, organizationId: org,
        entityName: 'SavedQuery', contextVersion: 1, ...(solutionId ? { solutionId } : {}), ownerId: row.id, ...fieldsIn,
        ...stamps() })
      return json({ savedQuery: strip(resource as unknown as Child, childHidden) }, 201)
    }
    const saved = await child('SavedQuery', queryId, row.id)
    if (!saved) return missing()
    if (method === 'DELETE') {
      await db.data.item(saved.id, org).delete(condition(saved))
      return empty()
    }
    if (method !== 'PUT') return allowed('PUT, DELETE')
    const fieldsIn = await input()
    if (!fieldsIn) return badBody()
    const { id, partitionKey, organizationId: o, entityName, contextVersion, ownerId, createdAt, createdBy, ownedBy } = saved
    const { resource } = await db.data.item(id, org).replace({ id, partitionKey, organizationId: o, entityName, contextVersion,
      ...(solutionId ? { solutionId } : {}), ownerId, ...fieldsIn, createdAt, createdBy, ownedBy, updatedAt: now(),
      updatedBy: userId }, condition(saved))
    return json({ savedQuery: strip(resource as unknown as Child, childHidden) })
  }

  // The shared credential route's reveal (`POST /api/v1/me/secrets/context { recordId }`), the only read of a key.
  async function reveal(recordId: unknown) {
    if (typeof recordId !== 'string' || !uuidPattern.test(recordId)) return
    const row = await lookup(recordId)
    if (row?.apiKeyEncrypted) return unseal(row.apiKeyEncrypted, key)
  }

  async function execute(row: Row, input: unknown, req: Request) {
    if (!objectWith(input, ['args','query','returnRequest']) ||
        input.query !== undefined && (typeof input.query !== 'string' || input.query.length > 50000)) return badBody()
    const args = input.args ?? {}
    if (!args || typeof args !== 'object' || Array.isArray(args)) return badBody()
    if (row.entityType === 'Prompt') {
      if (row.webSearch || (row.contextIds as string[] | undefined)?.length) return json({ error: 'tools-required' }, 501)
      const instruction = await prompt(row)
      if (!instruction) return badBody()
      const turn = new Request(req.url, { method: 'POST', headers: { authorization: req.headers.get('authorization') ?? '' },
        signal: req.signal, body: JSON.stringify({ messages: [{ role: 'user', content: JSON.stringify(args) }] }) })
      const answer = await editorChat(db, turn, call, { id: row.id, name: row.name ?? 'Prompt', role: 'Prompt' }, instruction, [],
        row.defaultModel as string | undefined)
      if (!answer.ok) return answer
      const reply = (await answer.text()).trim().split('\n').map(line => JSON.parse(line)).find(e => e.type === 'reply')
      if (!reply) return json({error:'model-unavailable'},503)
      return json({ ok: 1, body: reply.text })
    }
    // Reuse the checked HTTP and database transports. Never reinterpret a caller credential
    // as a stored API key or silently skip a required processing step.
    if (row.entityType === 'API' && !row.postprocessJS && !row.postprocessPrompt && row.useCallerKey !== 1) {
      return runCapability({ ...row, entityType: 'WebApi', httpMethod: row.httpMethod ?? 'GET' } as unknown as Saved,
        args as Record<string, unknown>, db)
    }
    if (row.entityType === 'Database' && row.engine) {
      if (input.query !== undefined && input.query !== row.query) return badBody()
      const query = row.query
      if (!query || typeof query !== 'string') return badBody()
      return runCapability({ ...row, query, operations: [0, 1] } as unknown as Saved, args as Record<string, unknown>, db)
    }
    return json({ error: 'unsupported-executor', message: 'This connection requires a different executor.' }, 501)
  }
  async function prompt(row: Row) {
    const parts = [String(row.instruction ?? '')]
    for (const id of (row.instructionContextIds ?? []) as string[]) {
      const item = await lookup(id)
      if (item?.entityType !== 'Text') return
      parts.push(String(item.content ?? ''))
    }
    return parts.join('\n').trim()
  }

  const SUBS = ['clone', 'agents', 'memory', 'saved-queries', 'run', 'test', 'chat', 'schema']
  const handle = async (req: Request, id?: string, sub?: string, childId?: string) => {
    const method = req.method
    const params = new URL(req.url).searchParams
    if (id === 'ai' && sub && !childId) return method === 'POST' ? editorDraft(db, req, call, sub) : allowed('POST')
    if (id === 'references' && !sub) return method === 'GET' ? referencePage(params) : allowed('GET')
    if (id === 'options' && !sub) {
      if (method !== 'GET') return allowed('GET')
      if (params.size) return invalid()
      return options()
    }
    if (!id) {
      if (method === 'GET') return page(params)
      if (method !== 'POST') return allowed('GET, POST')
      if (params.size) return invalid()
      return create(req)
    }
    if (!uuidPattern.test(id) || sub && !SUBS.includes(sub) ||
        childId && (sub !== 'memory' && sub !== 'saved-queries' || !uuidPattern.test(childId))) return missing()
    const listing = method === 'GET' && !childId && (sub === 'memory' || sub === 'saved-queries')
    if (params.size && !listing) return invalid()
    const row = await lookup(id)
    if (!row) return missing()
    // Only a context's owner changes it (owner, 2026-12-26): its fields, its memory and its saved queries. Running,
    // chatting with, probing or cloning it is a use, open to whoever reaches it.
    if (method !== 'GET' && !(sub && ['run','chat','schema','test','clone','agents'].includes(sub)) && !owns(row, userId))
      return json({ error: 'forbidden' }, 403)
    try {
      if (sub && ['run','chat','schema','test'].includes(sub)) {
        if (method !== 'POST') return allowed('POST')
        if (sub === 'schema') return row.entityType === 'Database' ? editorDraft(db, req, call, 'output-schema') : missing()
        if (sub === 'chat') {
          const system = row.entityType === 'Prompt' ? await prompt(row) : row.description ?? row.name
          const actions = row.entityType === 'API' || row.entityType === 'Database' ? [{
            name: 'lookup', description: String(row.description || row.name || 'Look up data'),
            parameters: { type: 'object', properties: Object.fromEntries(((row.parameters ?? []) as Parameter[]).map(p =>
              [p.name, { type: p.kind === 1 ? 'number' : p.kind === 2 ? 'boolean' : 'string' }])) },
            run: (args: Record<string, unknown>) => execute(row, { args }, req),
          }] : []
          if (!actions.length && row.entityType !== 'Prompt') return json({ error: 'unsupported-executor' }, 501)
          return editorChat(db, req, call, { id, name: row.name ?? row.entityType, role: row.entityType },
            String(system ?? 'Answer using the attached data.'), actions, row.defaultModel as string | undefined,
            row.entityType === 'Prompt' ? row.webSearch : undefined)
        }
        const body = await req.json().catch(() => null)
        if (sub === 'run') return execute(row, body, req)
        if (row.entityType !== 'Database' || !row.engine) return json({ error: 'unsupported-probe' }, 501)
        const table = body?.table || row.tableName
        if (typeof table !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/.test(table)) return badBody()
        const sample = row.engine === 2 ? JSON.stringify({ collection: table, filter: {}, limit: 1 })
          : row.engine === 3 ? 'SELECT TOP 1 * FROM c' : [1,5,7].includes(Number(row.engine)) ? 'SELECT * FROM ' + table + ' LIMIT 1' : undefined
        if (!sample) return json({ error: 'unsupported-probe' }, 501)
        const result = await execute({ ...row, tableName: table, query: sample, parameters: [] }, {}, req)
        if (!result.ok) return result
        const report = await result.json()
        return report.ok === 1 ? json({ ok: 1, sample: report.rows?.[0] ?? null }) : json(report)
      }
      if (sub === 'clone') return method === 'POST' ? await clone(req, row) : allowed('POST')
      if (sub === 'agents') return method === 'GET' ? await users(row) : allowed('GET')
      if (sub === 'memory') return await memory(req, row, childId)
      if (sub === 'saved-queries') return await savedQueries(req, row, childId)
      if (method === 'GET') return json({ context: present(row) })
      if (method === 'DELETE') return await remove(row)
      if (method !== 'PUT') return allowed('GET, PUT, DELETE')
      return await save(req, row)
    } catch (error) {
      if ((error as { code?: number }).code === 412) return json({ error: 'changed' }, 409)
      if ((error as { code?: number }).code === 404) return missing()
      throw error
    }
  }
  return Object.assign(handle, { reveal, lookup, options, ownSandbox, execute })
}
