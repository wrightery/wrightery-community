import { agentVisual, validVisual } from './agent-visual.js'
import { avatarPath, avatarThumbPath, ownAvatarPath } from './public-storage.js'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { ModelCall } from './editor-chat.js'
import { BAD, code, fields, list, onOff, secret, text, type Check, type capabilities } from './capabilities.js'
import { cacheRefreshAt, webSearchOptions, type contexts } from './contexts.js'
import { allowed, badBody, condition, empty, invalid, json, missing, objectWith } from './responses.js'
import { seal, uuidPattern, editable } from './credentials.js'
import { lookup as source } from './sources.js'
import { pageByChange, parsePage } from './paging.js'
import { editorChat, editorDraft, emailAction } from './editor-chat.js'
import { runCapability, type Saved } from './capability-run.js'
import type { Database } from './store.js'

type Row = Record<string, unknown> & { id: string; name: string; updatedAt: string; _etag: string }
type Reference = { id: string; name: string; kind?: string; title?: string }
const choice = (...values: number[]) => code(new Set(values))
/** An agent's gender, for casting it in videos (Gary, 2026-12-30): stated in its form, never guessed. */
export const GENDERS = ['woman', 'man', 'nonbinary'] as const
const gender: Check = v => typeof v === 'string' && (GENDERS as readonly string[]).includes(v) ? v : BAD
const number = (max: number): Check => v => typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= max ? v : BAD
const id: Check = v => typeof v === 'string' && uuidPattern.test(v) ? v : BAD
const links = list(id, 50)
const mode = choice(0, 1, 2)
const mapping = (key: RegExp, check: Check): Check => v => {
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).length > 50) return BAD
  return Object.entries(v).every(([k,x]) => key.test(k) && !['constructor','prototype','__proto__'].includes(k)
    && check(x) !== BAD) ? v : BAD
}
const input: Check = v => {
  const field = fields(v, { name: text(64), label: text(120), description: text(1000), kind: choice(0,1,2,3,4,5,6),
    required: onOff, default: x => typeof x === 'number' && Number.isFinite(x) ? x : text(4000)(x),
    placeholder: text(500), options: list(text(500), 100), multiFile: onOff, fileTypes: list(text(32), 100),
    pdfReading: mode, maxSizeBytes: number(100000000), acceptedMimeTypes: list(text(200), 100), format: text(64) })
  return field?.name && field.label && field.kind !== undefined && field.required !== undefined ? field : BAD
}
const checks: Record<string, Check> = {
  profileVersion: number(Number.MAX_SAFE_INTEGER), age: number(120), gender, sheetId: id, illustrationId: id, name: text(80), handle: text(100), specialty: text(500), tagline: text(200), description: text(4000), status: onOff,
  avatar: text(2048), instruction: text(50000), triggerPrompt: text(10000), greeting: text(4000), webSearch: mode,
  webSearchOptions, useDocuments: mode, contextIds: links, fileIds: links, sourceSearch: mode, sourceScope: choice(0,1),
  sourceIds: links, userOrgSources: onOff, capabilityIds: links, agentIds: links, instructionContextIds: links,
  callableByAgents: onOff, memories: list(v => {
    const m = fields(v, { contextId: id, read: onOff, write: onOff })
    return m?.contextId && m.read && m.write ? m : BAD
  }, 50), enabledToolNames: list(text(128), 200), contextOutput: mapping(uuidPattern, mode),
  roleIds: links, primaryPalette: text(64), llmRouter: mode, sandboxId: id, sandboxKey: secret(8192),
  defaultModel: text(200), apiMode: onOff, resultFieldMapping: mapping(/^[a-z][A-Za-z0-9]{0,63}$/, text(500)),
  cacheKeyPrompt: text(10000), cacheLevel: choice(0,1,2,3), cacheMinutes: number(525600), cacheRefreshAt,
  runInput: text(50000), formSchema: v => {
    const form = fields(v, { fields: list(input, 100), submitLabel: text(80) })
    return form?.fields ? form : BAD
  }, maxToolRounds: number(8), outputFormat: choice(0,1), outputSchema: text(50000),
}

function present(row: Record<string, unknown>) {
  const keys = ['id','createdAt','updatedAt', ...Object.keys(checks).filter(k => k !== 'sandboxKey')]
  return { ...Object.fromEntries(keys.filter(k => row[k] !== undefined).map(k => [k, row[k]])),
    ...(row.sandboxKeyEncrypted ? { hasSandboxKey: 1 } : {}) }
}

async function ownedAgent(db: Database, org: string, owner: string, solutionId: string | undefined, id: string) {
  const { resource: row } = await db.data.item(id, org).read<Row>()
  if (row && row.id === id && row.organizationId === org && row.partitionKey === org && row.ownedBy === owner &&
      row.solutionId === solutionId && row.entityName === 'Member' && row.entityType === 'Agent' &&
      row.agentVersion === 1 && !('garbageBinAt' in row)) return row
}

function answer(db: Database, req: Request, call: ModelCall, row: Row, instructions: string[],
  actions: Parameters<typeof editorChat>[5] = []) {
  return editorChat(db, req, { ...call, owner: { entityName: 'Agent', id: row.id } },
    { id: row.id, name: row.name, role: 'Agent' }, instructions.join('\n'), actions, row.defaultModel as string | undefined, row.webSearch)
}

// Only the named published agent. No access to the owner's editor, other agents or private tools.
export async function publishedAgentChat(db: Database, req: Request, call: ModelCall, id: string, referenceGuide?: string) {
  const row = await ownedAgent(db, call.executor.organizationId, call.executor.userId, call.solutionId, id)
  if (!row || row.status !== 1 || row.llmRouter || row.webSearchOptions || row.sourceSearch || row.useDocuments ||
      ['contextIds','instructionContextIds','capabilityIds','agentIds','memories','fileIds','sourceIds','enabledToolNames']
        .some(key => Array.isArray(row[key]) && row[key].length)) return missing()
  if (req.method === 'GET') return json({ available: 1 })
  if (req.method !== 'POST') return allowed('GET, POST')
  return answer(db, req, call, row, [String(row.instruction ?? ''), ...(referenceGuide ? [referenceGuide] : [])])
}

export function agents(db: Database, org: string, owner: string, solutionId: string | undefined,
  contextsApi: ReturnType<typeof contexts>, capabilitiesApi: ReturnType<typeof capabilities>,
  call: ModelCall) {
  // Only an agent's owner reaches it here, so every agent answered is one the caller may change (owner, 2026-12-26).
  const shown = (row: Record<string, unknown>) => ({ ...present(row), editable: editable(row as { ownedBy?: unknown }, owner) })
  const get = async (id: string) => (await db.data.item(id, org).read<Row>()).resource
  const own = (id: string) => ownedAgent(db, org, owner, solutionId, id)
  async function references(row: Record<string, unknown>, validate: boolean) {
    const refs: Record<string, Reference[]> = { contexts: [], files: [], agents: [], capabilities: [], roles: [], sources: [] }
    const ids = (k: string) => (row[k] ?? []) as string[]
    const memories = (row.memories ?? []) as { contextId: string }[]
    const linked = [...new Set([...ids('contextIds'), ...ids('instructionContextIds'), ...memories.map(m => m.contextId)])]
    const groups: [string, string[]][] = [['contexts', linked], ['capabilities', ids('capabilityIds')],
      ['agents', ids('agentIds')], ['roles', ids('roleIds')], ['sources', ids('sourceIds')], ['files', ids('fileIds')]]
    for (const [group, targets] of groups) {
      const rows = await Promise.all(targets.map(async id => {
        if (group === 'contexts') {
          const context = await contextsApi.lookup(id)
          if (!context || memories.some(m => m.contextId === id) && context.entityType !== 'Memory' ||
              ids('instructionContextIds').includes(id) && context.entityType !== 'Text') return
          return { id, name: context.name ?? '', kind: context.entityType }
        }
        if (group === 'capabilities') {
          const capability = await capabilitiesApi.lookup(id)
          if (capability) return { id, name: String(capability.name ?? ''), kind: capability.entityType }
          return
        }
        if (group === 'agents') {
          const agent = id !== row.id ? await own(id) : undefined
          if (agent) return { id, name: agent.name }
          return
        }
        if (group === 'roles') {
          const role = await get(id)
          if (role?.entityName === 'Role' && role.organizationId === org && role.partitionKey === org &&
              !role.garbageBinAt) return { id, name: role.name }
          return
        }
        const file = await source(db, { organizationId: org, createdBy: owner, solutionId }, id)
        if (file) return { id, name: file.title ?? '', title: file.title ?? '', entityType: file.entityType }
      }))
      if (validate && rows.includes(undefined)) return
      refs[group] = rows.flatMap(r => r ? [r] : [])
    }
    return refs
  }

  async function listAgents(params: URLSearchParams) {
    for (const key of params.keys()) if (!['limit','after','q','ids'].includes(key) || params.getAll(key).length > 1) return invalid()
    const page = parsePage(params, 100)
    if (typeof page === 'string') return invalid()
    const ids = params.get('ids')?.split(',')
    if (ids) {
      if (ids.length > 50 || ids.some(id => !uuidPattern.test(id))) return invalid()
      return json({ agents: (await Promise.all(ids.map(own))).flatMap(r => r ? [shown(r)] : []), next: null })
    }
    const where = ["c.entityName = 'Member'", "c.entityType = 'Agent'", 'c.agentVersion = 1', 'c.organizationId = @org',
      'c.partitionKey = @org', 'c.ownedBy = @me', 'NOT IS_DEFINED(c.garbageBinAt)',
      solutionId ? 'c.solutionId = @app' : 'NOT IS_DEFINED(c.solutionId)']
    const args = [{ name: '@org', value: org }, { name: '@me', value: owner }]
    if (solutionId) args.push({ name: '@app', value: solutionId })
    const q = params.get('q')?.trim().slice(0, 200)
    if (q) { where.push('CONTAINS(c.name, @q, true)'); args.push({ name: '@q', value: q }) }
    const result = await pageByChange<Row>(db, org, page, where, args)
    return json({ agents: result.rows.map(shown), next: result.next })
  }

  const toolName = (kind: string, id: string) => kind + '_' + id.replaceAll('-', '')
  async function tools(row: Row, req: Request) {
    const input = req.method === 'POST' ? await req.json().catch(() => null) : row
    const result = []
    for (const key of ['contextIds','capabilityIds']) {
      const values = input?.[key] ?? []
      if (!Array.isArray(values) || values.length > 50 || values.some(v => id(v) === BAD)) return badBody()
      for (const value of values) {
        const capability = key === 'capabilityIds'
        const r = capability ? await capabilitiesApi.lookup(value) : await contextsApi.lookup(value)
        if (r && (capability || ['Prompt','Database','API'].includes(r.entityType))) result.push({
          name: toolName(capability ? 'cap' : 'ctx', value), contextId: value, contextName: r.name, description: r.description })
      }
    }
    return json({ tools: result })
  }

  async function chat(req: Request, row: Row) {
    if (row.status === -1) return missing()
    if (row.llmRouter) return json({ error: 'sandbox-required' }, 503)
    const actions = []
    for (const id of (row.capabilityIds ?? []) as string[]) {
      const cap = await capabilitiesApi.lookup(id)
      if (!cap) continue
      const run = (args: Record<string, unknown>) => runCapability(cap as unknown as Saved, args, db)
      const parameters = (cap.parameters ?? []) as { name: string; description?: string; required: number; kind: number }[]
      const action = cap.entityType === 'SendEmail' ? emailAction(run) : {
        description: String(cap.description ?? cap.name ?? cap.entityType), run,
        parameters: { type: 'object', additionalProperties: false,
          properties: Object.fromEntries(parameters.map(p => [p.name, { description: p.description,
            type: p.kind === 1 ? 'number' : p.kind === 2 ? 'boolean' : 'string' }])),
          required: parameters.filter(p => p.required === 1).map(p => p.name) } }
      const name = toolName('cap', id)
      if (!Array.isArray(row.enabledToolNames) || !row.enabledToolNames.includes(name)) continue
      actions.push({ ...action, name, description: String(cap.name ?? '') + ' ' + action.description })
    }
    for (const id of (row.contextIds ?? []) as string[]) {
      const name = toolName('ctx', id)
      if (!Array.isArray(row.enabledToolNames) || !row.enabledToolNames.includes(name)) continue
      const ctx = await contextsApi.lookup(id)
      if (!ctx || !['API','Database','Prompt'].includes(ctx.entityType)) continue
      const parameters = (ctx.parameters ?? []) as { name: string; kind: number }[]
      actions.push({ name, description: String(ctx.description ?? ctx.name ?? 'Look up data'),
        parameters: { type: 'object', properties: Object.fromEntries(parameters.map(p =>
          [p.name, { type: p.kind === 1 ? 'number' : p.kind === 2 ? 'boolean' : 'string' }])) },
        run: (args: Record<string, unknown>) => contextsApi.execute(ctx, { args }, req) })
    }
    const instructions = [String(row.instruction ?? ''), 'Only carry out an action if the user explicitly asks.']
    for (const id of (row.instructionContextIds ?? []) as string[]) {
      const context = await contextsApi.lookup(id)
      if (context?.entityType === 'Text' && typeof context.content === 'string') instructions.push(context.content)
    }
    return answer(db, req, call, row, instructions, actions)
  }

  // POST /api/v1/agents/{id}/avatar/upload-url `{ contentType: "image/jpeg" }` (moved from the platform's
  // /api/v1/me/agents/{id}/avatar/upload-url, 2026-12-26): short-lived, write-only addresses for the agent's photo, a 512px
  // portrait and a 128px thumb the browser makes as JPEG and uploads itself; its save then sets `avatar` to `publicUrl`.
  // Replacements use fresh keys so a partial upload or a rejected Save cannot change either live image.
  async function avatarUpload(req: Request, row: Row) {
    const body: unknown = await req.json().catch(() => null)
    if (!objectWith(body, ['contentType']) || (body as { contentType?: unknown }).contentType !== 'image/jpeg') return badBody()
    if (!db.publicFiles) return json({ error: 'storage-unavailable' }, 503)
    const folder = row.avatar ? `${org}/portraits/${randomUUID()}` : org
    const portrait = avatarPath(folder, row.id), thumb = avatarThumbPath(folder, row.id)
    if (!row.avatar) await Promise.all([db.publicFiles.retire(portrait), db.publicFiles.retire(thumb)])
    const upload = db.publicFiles.uploadUrl(portrait, 'image/jpeg')
    return json({ uploadUrl: upload.uploadUrl, publicUrl: upload.publicUrl, key: portrait, expiresOn: upload.expiresOn,
      thumbUploadUrl: db.publicFiles.uploadUrl(thumb, 'image/jpeg').uploadUrl })
  }

  return async (req: Request, id?: string, sub?: string) => {
    const { method } = req
    const params = new URL(req.url).searchParams
    if (id === 'options' && !sub) return method === 'GET' ? contextsApi.options() : allowed('GET')
    if (id === 'ai' && sub) return method === 'POST' ? editorDraft(db, req, call, sub) : allowed('POST')
    if (!id && method === 'GET') return listAgents(params)
    if (id && !uuidPattern.test(id)) return missing()
    const row = id ? await own(id) : undefined
    if (id && !row) {
      // Only identify a legacy record on a read. Missing or out-of-scope IDs never select another backend.
      if (method === 'GET' && !sub && !params.size) {
        const legacy = await get(id)
        if (legacy && legacy.id === id && legacy.organizationId === org && legacy.partitionKey === org &&
            (legacy.ownedBy ?? legacy.createdBy) === owner && !('agentVersion' in legacy) &&
            (!legacy.solutionId || legacy.solutionId === solutionId) && !('garbageBinAt' in legacy) &&
            legacy.agentType !== 'User' && legacy.entityType !== 'User' &&
            (legacy.entityName === 'Agent' || legacy.entityName === 'Member' && legacy.entityType === 'Agent'))
          return json({ error: 'legacy-agent' }, 409)
      }
      return missing()
    }
    if (row && sub === 'visuals') return agentVisual(db,org,owner,solutionId,row,req)
    if (row && sub === 'avatar/upload-url') return method === 'POST' ? avatarUpload(req, row) : allowed('POST')
    if (row && sub === 'tools') return ['GET','POST'].includes(method) ? tools(row, req) : allowed('GET, POST')
    if (row && sub === 'chat') return method === 'POST' ? chat(req, row) : allowed('POST')
    if (sub) return missing()
    if (method === 'GET' && row && params.get('raw') === '1') return json({ row: shown(row) })
    if (method === 'GET' && row) return json({ agent: shown(row), references: await references(row, false) })
    try {
      if (method === 'DELETE' && row) {
        await db.data.item(row.id, org).delete(condition(row))
        return empty()
      }
      if (method !== (id ? 'PUT' : 'POST')) return allowed(id ? 'GET, PUT, DELETE' : 'GET, POST')
      const patch: unknown = await req.json().catch(() => null)
      if (!objectWith(patch, Object.keys(checks)) || !Object.keys(patch).length || JSON.stringify(patch).length > 300000) return badBody()
      const now = new Date().toISOString()
      const next: Record<string, unknown> = { ...(row ?? { id: randomUUID(), partitionKey: org, organizationId: org,
        entityName: 'Member', entityType: 'Agent', agentVersion: 1, status: 1, createdAt: now, createdBy: owner,
        ownedBy: owner, ...(solutionId ? { solutionId } : {}) }), updatedAt: now, updatedBy: owner }
      for (const [key, raw] of Object.entries(patch)) {
        if (raw === null) { delete next[key === 'sandboxKey' ? 'sandboxKeyEncrypted' : key]; continue }
        const value = checks[key](raw)
        if (value === BAD) return badBody()
        if (key === 'sandboxKey') next.sandboxKeyEncrypted = seal(value as string, db.encryptionKey)
        // A photo is the agent's own upload (`/avatar/upload-url`), never an arbitrary address; one already there stays.
        else if (key === 'avatar' && value !== row?.avatar && !ownAvatarPath(value as string, org, next.id as string))
          return json({ error: 'invalid-avatar', message: 'Upload the photo through the avatar API first.' }, 400)
        else next[key] = value
      }
      for (const [field,type] of [['sheetId','Sheet'],['illustrationId','Illustration']] as const) {
        if (row?.avatar !== next.avatar) delete next[field]
        if (patch[field] != null && (!row || row.avatar!==next.avatar || !await validVisual(db,row,patch[field],type))) return badBody()
      }
      if (!next.name || next.userOrgSources === 1 && !solutionId) return badBody()
      if (!next.llmRouter) { delete next.sandboxId; delete next.sandboxKeyEncrypted }
      else if (!next.sandboxId || !await contextsApi.ownSandbox(next.sandboxId as string)) return badBody()
      if (row && row.sandboxId !== next.sandboxId && !patch.sandboxKey) delete next.sandboxKeyEncrypted
      // agentVersion identifies the storage schema. Only profiles enrolled in
      // repository versioning have a profileVersion. Ordinary form edits advance
      // it, while a promotion can skip versions but never roll a number back.
      if (patch.profileVersion === null) return badBody()
      if (row && typeof row.profileVersion === 'number') {
        const changed = Object.keys(checks).some(key => key !== 'profileVersion' &&
          !isDeepStrictEqual(row[key], next[key])) || row.sandboxKeyEncrypted !== next.sandboxKeyEncrypted
        const minimum = row.profileVersion + Number(changed)
        if (patch.profileVersion === undefined) next.profileVersion = minimum
        if (!Number.isSafeInteger(next.profileVersion) || Number(next.profileVersion) < minimum)
          return json({ error: 'profile-version-conflict', message: 'Check the latest agent profile version before saving.' }, 409)
      }
      const refs = await references(next, true)
      if (!refs) return json({ error: 'invalid-reference' }, 400)
      if (params.get('preview') === '1') return json({ row: shown(next) })
      if (params.size) return invalid()
      if (row) await db.data.item(row.id, org).replace(next, condition(row))
      else await db.data.items.create(next)
      return json({ agent: shown(next), references: refs }, row ? 200 : 201)
    } catch (e) {
      if ((e as { code?: number }).code === 412) return json({ error: 'changed' }, 409)
      throw e
    }
  }
}
