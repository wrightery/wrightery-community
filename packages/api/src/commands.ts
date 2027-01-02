import { videoCommandDefaults } from './video-instructions.generated.js'
import { randomUUID } from 'node:crypto'
import { COMMAND_APPLY, PARAMETER_KINDS, codes } from './catalog.js'
import { BAD, PROVENANCE, code, fields, list, parameters, text, word, words, type Check } from './capabilities.js'
import { uuidPattern, owns, editable } from './credentials.js'
import { pageByChange, parsePage } from './paging.js'
import { allowed, badBody, condition, empty, invalid, json, missing } from './responses.js'
import type { Database } from './store.js'

// API 10. A Command is something a member asks the team to do from a conversation's "/" menu: a task its holder (an
// agent holding a Role that has the command) does from a prompt, or a run of one Capability. Commands are the
// organization's: every member reads them; only their owner changes them (owner, 2026-12-26). Only rows written by this design
// (commandVersion 1) are read.
export const COMMAND_KINDS = ['Prompt', 'WebApi', 'Database', 'SendEmail'] as const
// The kinds of work a command is offered on: the Works API's record types. None means any conversation.
export const WORK_KINDS = ['Article', 'Book', 'Post', 'Audio', 'Report', 'Video'] as const
type Kind = typeof COMMAND_KINDS[number]
type Row = Record<string, unknown> & { id: string; organizationId: string; partitionKey: string; entityName: string
  entityType: Kind; commandVersion: number; name: string; ownedBy: string; createdBy: string; createdAt: string
  updatedAt: string; solutionId?: string; _etag: string }

// The word after "/": lowercase letters, digits and hyphens, starting with a letter.
export const COMMAND_NAME = /^[a-z][a-z0-9-]{0,39}$/
const commandName: Check = v => typeof v === 'string' && COMMAND_NAME.test(v) ? v : BAD
const id: Check = v => typeof v === 'string' && uuidPattern.test(v) ? v.toLowerCase() : BAD
const links = list(id, 50)
const count: Check = v => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 12 ? v : BAD
// The task, one Markdown prompt per kind of work and a `default` for the rest; at least one.
const prompts: Check = v => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return BAD
  // A kind left empty has no prompt of its own.
  const entries = Object.entries(v).filter(([, value]) => !(typeof value === 'string' && !value.trim()))
  if (!entries.length || entries.length > WORK_KINDS.length + 1) return BAD
  const out: Record<string, string> = {}
  for (const [key, value] of entries) {
    const prompt = text(20000)(value)
    if (prompt === BAD || key !== 'default' && !(WORK_KINDS as readonly string[]).includes(key)) return BAD
    out[key] = prompt as string
  }
  return out
}
const common: Record<string, Check> = { entityType: word([...COMMAND_KINDS]), name: commandName, label: text(120),
  description: text(1000), workKinds: list(word([...WORK_KINDS]), WORK_KINDS.length), parameters,
  next: list(commandName, 20), capabilityIds: links, contextIds: links }
const runsCapability: Record<string, Check> = { capabilityId: id, instruction: text(10000) }
const byKind: Record<Kind, Record<string, Check>> = {
  Prompt: { prompts, apply: code(codes(COMMAND_APPLY)), options: count },
  WebApi: runsCapability, Database: runsCapability, SendEmail: runsCapability,
}
const required: Record<Kind, string[]> = {
  Prompt: ['prompts', 'apply'], WebApi: ['capabilityId'], Database: ['capabilityId'], SendEmail: ['capabilityId'],
}

function body(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return
  const kind = (input as { entityType?: unknown }).entityType
  if (typeof kind !== 'string' || !(COMMAND_KINDS as readonly string[]).includes(kind)) return
  // An empty list or text is the same as none: a form may send what it shows.
  const given = Object.fromEntries(Object.entries(input)
    .filter(([, v]) => !(Array.isArray(v) && !v.length) && !(typeof v === 'string' && !v.trim())))
  const out = fields(given, { ...common, ...byKind[kind as Kind] })
  if (!out || !['name', 'label', ...required[kind as Kind]].every(field => field in out)) return
  return out as Record<string, unknown> & { entityType: Kind; name: string }
}

const hidden = new Set(['partitionKey', 'solutionId', 'commandVersion'])
function present(row: Row) {
  const out: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(row)) if (!name.startsWith('_') && !hidden.has(name)) out[name] = value
  return out
}

export function commands(db: Database, organizationId: string, userId: string, solutionId: string | undefined,
  capabilitiesApi: { lookup: (id: string) => Promise<Record<string, unknown> | undefined> },
  contextsApi: { lookup: (id: string) => Promise<Record<string, unknown> | undefined> }, runsOrganization: () => Promise<boolean>) {
  const org = organizationId
  const scope = () => {
    const where = ["c.entityName = 'Command'", 'c.commandVersion = 1', 'c.organizationId = @org', 'c.partitionKey = @org',
      solutionId ? 'c.solutionId = @app' : 'NOT IS_DEFINED(c.solutionId)']
    const args: { name: string; value: string | string[] | number }[] = [{ name: '@org', value: org },
      ...(solutionId ? [{ name: '@app', value: solutionId }] : [])]
    return { where, args }
  }
  const mine = (row: Row) => row.organizationId === org && row.partitionKey === org && row.entityName === 'Command' &&
    row.commandVersion === 1 && row.solutionId === solutionId && COMMAND_KINDS.includes(row.entityType)
  async function lookup(id: string) {
    const { resource: row } = await db.data.item(id, org).read<Row>()
    if (row && row.id === id && mine(row)) return row
  }
  // Only a command's owner changes it (owner, 2026-12-26); every member reads it. `editable` says which.
  const mayChange = (row: Row) => owns(row, userId)
  const shown = (row: Row) => ({ ...present(row), editable: editable(row, userId) })

  // The same name may not be another command's: one name is always one command (the "/" menu lists it once).
  async function taken(name: string, except?: string) {
    const { where, args } = scope()
    const { resources } = await db.data.items.query<string>({
      query: `SELECT VALUE c.id FROM c WHERE ${where.join(' AND ')} AND c.name = @name`,
      parameters: [...args, { name: '@name', value: name }],
    }, { partitionKey: org }).fetchAll()
    return resources.some(other => other !== except)
  }

  // What a command refers to must be this organization's and app's: Capabilities and Contexts it uses, and the one
  // Capability a WebApi, Database or SendEmail command runs, of its own kind. One the save adds must be one the saving
  // member reaches (their own, or any for the organization's owner and Admins), as an agent's references are; one already there stays.
  async function references(input: Record<string, unknown>, row?: Row) {
    const listOf = (record: Record<string, unknown> | undefined, field: string) => (record?.[field] as string[] | undefined) ?? []
    const capabilityIds = [...new Set([...listOf(input, 'capabilityIds'), ...(input.capabilityId ? [input.capabilityId as string] : [])])]
    const contextIds = listOf(input, 'contextIds')
    const had = new Set([...listOf(row, 'capabilityIds'), ...listOf(row, 'contextIds'), ...(row?.capabilityId ? [row.capabilityId as string] : [])])
    const kinds = new Map<string, unknown>()
    for (const capability of capabilityIds) {
      const found = had.has(capability) ? await saved(capability, 'Capability') : await capabilitiesApi.lookup(capability)
      if (!found) return false
      kinds.set(capability, found.entityType)
    }
    for (const context of contextIds)
      if (!(had.has(context) ? await saved(context, 'Context') : await contextsApi.lookup(context))) return false
    return !input.capabilityId || kinds.get(input.capabilityId as string) === input.entityType
  }
  // A record the command already refers to: still there, of its kind, in this organization and app.
  async function saved(id: string, entityName: 'Capability' | 'Context') {
    const { resource } = await db.data.item(id, org).read<Record<string, unknown>>()
    if (resource && resource.id === id && resource.organizationId === org && resource.partitionKey === org &&
        resource.entityName === entityName && resource.solutionId === solutionId &&
        (entityName === 'Capability' ? resource.capabilityVersion === 1 : resource.contextVersion === 1)) return resource
  }

  async function page(params: URLSearchParams) {
    for (const name of params.keys())
      if (!['limit', 'after', 'q', 'kinds', 'ids'].includes(name) || params.getAll(name).length !== 1) return invalid()
    const f = parsePage(params, 50)
    if (typeof f === 'string') return json({ error: f }, 400)
    const { where, args } = scope()
    const kinds = params.get('kinds')?.split(',').map(k => k.trim()).filter(Boolean)
    if (kinds?.some(k => !(COMMAND_KINDS as readonly string[]).includes(k))) return json({ error: 'invalid-kinds' }, 400)
    if (kinds?.length) {
      where.push('ARRAY_CONTAINS(@kinds, c.entityType)')
      args.push({ name: '@kinds', value: kinds })
    }
    const idsParam = params.get('ids')
    if (idsParam !== null) {
      const ids = idsParam.split(',').map(i => i.trim().toLowerCase()).filter(Boolean)
      if (!ids.length || ids.length > 50 || ids.some(i => !uuidPattern.test(i))) return json({ error: 'invalid-ids' }, 400)
      const { resources } = await db.data.items.query<Row>({
        query: `SELECT * FROM c WHERE ${where.join(' AND ')} AND ARRAY_CONTAINS(@ids, c.id)`,
        parameters: [...args, { name: '@ids', value: ids }],
      }, { partitionKey: org }).fetchAll()
      const byId = new Map(resources.map(r => [r.id, r]))
      return json({ commands: [...new Set(ids)].flatMap(i => byId.has(i) ? [shown(byId.get(i)!)] : []), next: null })
    }
    const q = params.get('q')?.trim().slice(0, 200) ?? ''
    const terms = words(q)
    if (q && !terms.length) return json({ commands: [], next: null })
    terms.forEach((term, i) => {
      where.push(`(CONTAINS(c.name, @w${i}, true) OR CONTAINS(c.label, @w${i}, true))`)
      args.push({ name: `@w${i}`, value: term })
    })
    const result = await pageByChange<Row>(db, org, f, where, args)
    return json({ commands: result.rows.map(shown), next: result.next })
  }

  // An organization-wide video override is opt-in. A similarly named member
  // command must never become a director instruction by accident.
  const systemCommand = (name:string) => videoCommandDefaults.find(c=>c.name===name)
  const defaultCommand = (item:typeof videoCommandDefaults[number],canEdit:boolean) => ({
    ...item,id:'video-default-'+item.name,videoDefault:1,entityName:'Command',entityType:'Prompt',
    organizationId:org,workKinds:['Video'],apply:0,editable:canEdit?1:-1,
  })
  async function videoCatalog() {
    const {where,args}=scope()
    const {resources}=await db.data.items.query<Row>({
      query:`SELECT * FROM c WHERE ${where.join(' AND ')} AND IS_DEFINED(c.videoAction)`,parameters:args,
    },{partitionKey:org}).fetchAll()
    const saved = new Map(resources.filter(c=>mine(c)&&c.videoAction).map(c=>[c.name,c]))
    const canEdit=await runsOrganization()
    return json({commands:videoCommandDefaults.map(item=>{
      const row=saved.get(item.name)
      return row ? shown(row) : defaultCommand(item,canEdit)
    })})
  }
  async function videoFields(input:Record<string,unknown> & {name:string}, row?:Row) {
    const spec=systemCommand(input.name)
    if (!spec || !(input.workKinds as string[]|undefined)?.includes('Video')) return row?.videoAction ? badBody() : undefined
    if (!await runsOrganization()) return json({error:'forbidden'},403)
    const prompts=input.prompts as Record<string,string>|undefined
    if ((row && row.name!==input.name) || input.entityType!=='Prompt' || input.apply!==0 ||
        (input.workKinds as string[]).length!==1 || !prompts?.default || Object.keys(prompts).some(k=>!['default','Video'].includes(k)) ||
        (spec.videoAction==='ai' ? !prompts.Video || prompts.Video.length>2000 : !!prompts.Video) ||
        ['parameters','next','capabilityIds','contextIds','options'].some(key=>key in input)) return badBody()
    input.videoAction=spec.videoAction
  }

  const handle = async (req: Request, id?: string) => {
    const method = req.method
    const params = new URL(req.url).searchParams
    if (id==='video' || id?.startsWith('video-default-')) {
      if (method!=='GET') return allowed('GET')
      if (params.size) return invalid()
      if (id==='video') return videoCatalog()
      const spec=systemCommand(id.slice('video-default-'.length))
      return spec ? json({command:defaultCommand(spec,await runsOrganization())}) : missing()
    }
    if (id === 'options') {
      if (method !== 'GET') return allowed('GET')
      if (params.size) return invalid()
      return json({ kinds: COMMAND_KINDS, applyActions: COMMAND_APPLY, workKinds: WORK_KINDS, parameterKinds: PARAMETER_KINDS })
    }
    if (!id) {
      if (method === 'GET') return page(params)
      if (method !== 'POST') return allowed('GET, POST')
      if (params.size) return invalid()
      const input = body(await req.json().catch(() => null))
      if (!input) return badBody()
      const refused=await videoFields(input)
      if (refused) return refused
      if (!await references(input)) return json({ error: 'invalid-reference' }, 400)
      if (await taken(input.name)) return json({ error: 'name-taken' }, 409)
      const now = new Date().toISOString()
      const row = { id: randomUUID(), partitionKey: org, organizationId: org, entityName: 'Command', commandVersion: 1,
        ...(solutionId ? { solutionId } : {}), ...input,
        createdAt: now, updatedAt: now, createdBy: userId, updatedBy: userId, ownedBy: userId }
      const { resource } = await db.data.items.create(row)
      return json({ command: shown(resource as unknown as Row) }, 201)
    }
    if (!uuidPattern.test(id)) return missing()
    if (params.size) return invalid()
    const row = await lookup(id)
    if (!row) return missing()
    if (method === 'GET') return json({ command: shown(row) })
    if (method !== 'PUT' && method !== 'DELETE') return allowed('GET, PUT, DELETE')
    if (!mayChange(row) || row.videoAction && !await runsOrganization()) return json({ error: 'forbidden' }, 403)
    try {
      if (method === 'DELETE') {
        await db.data.item(id, org).delete(condition(row))
        return empty()
      }
      const input = body(await req.json().catch(() => null))
      if (!input) return badBody()
      const refused=await videoFields(input, row)
      if (refused) return refused
      if (!await references(input, row)) return json({ error: 'invalid-reference' }, 400)
      if (await taken(input.name, id)) return json({ error: 'name-taken' }, 409)
      // A save replaces every field. Who made and owns the command, and an import's provenance, never change.
      const { partitionKey, organizationId: o, entityName, commandVersion, createdAt, createdBy, ownedBy } = row
      const provenance = Object.fromEntries(PROVENANCE.flatMap(f => row[f] === undefined ? [] : [[f, row[f]]]))
      const next = { id, partitionKey, organizationId: o, entityName, commandVersion, ...provenance,
        ...(solutionId ? { solutionId } : {}), ...input,
        createdAt, createdBy, ownedBy, updatedAt: new Date().toISOString(), updatedBy: userId }
      const { resource } = await db.data.item(id, org).replace(next, condition(row))
      return json({ command: shown(resource as unknown as Row) })
    } catch (error) {
      if ((error as { code?: number }).code === 412) return json({ error: 'changed' }, 409)
      if ((error as { code?: number }).code === 404) return missing()
      throw error
    }
  }
  return Object.assign(handle, { lookup })
}
