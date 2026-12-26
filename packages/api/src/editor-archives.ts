import { randomUUID } from 'node:crypto'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { uuidPattern } from './credentials.js'
import { allowed, badBody, condition, headers, json, missing, objectWith } from './responses.js'
import type { Database } from './store.js'

const entities = ['Agent', 'Context', 'Capability'] as const
type Entity = typeof entities[number]
type Ref = { entity: Entity; id: string }
type RecordData = Record<string, unknown>
type Entry = Ref & { root: boolean; data: RecordData; todo: string[] }
type Handler = (req: Request, id?: string) => Promise<Response>
const meta = new Set(['id','entityName','organizationId','createdAt','updatedAt','createdBy','updatedBy','ownedBy',
  'hasApiKey','hasSandboxKey','configVersion','cacheFlushedAt','memoryCount','editable','fromId','fromTS','fromSyncedAt','lineageId','syncBase'])
const omit = ['apiKey','uri','sandboxKey','sandboxId','roleIds','memberIds','fileIds','sourceIds','avatar']
const refs = { contextIds: 'Context', instructionContextIds: 'Context', capabilityIds: 'Capability', agentIds: 'Agent' } as const
const valid = (r: Ref) => r && entities.includes(r.entity) && typeof r.id === 'string' && uuidPattern.test(r.id)
const limit = 1024 * 1024
const encode = (value: unknown) => strToU8(JSON.stringify(value))
const rowKey = (entity: Entity) => entity.toLowerCase()
const folder = (r: Ref) => 'records/' + rowKey(r.entity) + '/' + r.id

function dependencies(data: RecordData): Ref[] {
  const out: Ref[] = []
  for (const [key, entity] of Object.entries(refs))
    for (const id of (data[key] ?? []) as string[]) out.push({ entity, id })
  for (const item of (data.memories ?? []) as { contextId: string }[]) out.push({ entity: 'Context', id: item.contextId })
  return out
}

function decode(bytes: Uint8Array): Entry[] {
  // Editor archives contain stored JSON only. Reject compressed or oversized entries before extraction.
  let total = 0, count = 0
  const files = unzipSync(bytes, { filter: file => {
    total += file.originalSize
    if (file.compression !== 0 || file.originalSize !== file.size || total > limit || ++count > 201 ||
        !/^(bundle\.json|records\/(agent|context|capability)\/[a-f0-9-]+\/(manifest|record)\.json)$/.test(file.name)) throw Error()
    return true
  } })
  const bundle = JSON.parse(strFromU8(files['bundle.json']))
  if (bundle.formatVersion !== 1 || bundle.editorVersion !== 1 || !Array.isArray(bundle.records) ||
      !bundle.records.length || bundle.records.length > 100 || !Array.isArray(bundle.roots)) throw Error()
  const seen = new Map<string, Entity>()
  return bundle.records.map((r: Ref) => {
    if (!valid(r) || seen.has(r.id)) throw Error()
    const data = JSON.parse(strFromU8(files[folder(r) + '/record.json']))
    if (!data || typeof data !== 'object' || Array.isArray(data) ||
        Object.keys(data).some(k => omit.includes(k) || meta.has(k)) ||
        dependencies(data).some(dep => seen.get(dep.id) !== dep.entity)) throw Error()
    const manifest = JSON.parse(strFromU8(files[folder(r) + '/manifest.json']))
    if (!Array.isArray(manifest.todo) || manifest.todo.some((t: unknown) => typeof t !== 'string')) throw Error()
    seen.set(r.id, r.entity)
    return { entity: r.entity, id: r.id, data, root: bundle.roots.some((root: Ref) => root.id === r.id), todo: manifest.todo }
  })
}

function remap(row: Entry, ids: Map<string,string>) {
  const data = { ...row.data }
  const map = (id: string) => ids.get(id)!
  for (const key of Object.keys(refs)) if (data[key]) data[key] = (data[key] as string[]).map(map)
  if (Array.isArray(data.memories)) data.memories = data.memories.map(m => ({ ...m, contextId: map(m.contextId) }))
  if (data.contextOutput) data.contextOutput = Object.fromEntries(Object.entries(data.contextOutput).map(([k,v]) => [map(k),v]))
  if (Array.isArray(data.enabledToolNames)) data.enabledToolNames = data.enabledToolNames.map(name => {
    for (const [from,to] of ids) if (name === 'cap_' + from.replaceAll('-', '') || name === 'ctx_' + from.replaceAll('-', ''))
      return name.slice(0,4) + to.replaceAll('-', '')
    return name
  })
  return data
}

// Plan and apply are separate. Only copy into new IDs. The existing member-scoped write handlers
// validate each item, including its references. An archive never grants permission to replace a record.
export function editorArchives(db: Database, org: string, owner: string, solutionId: string | undefined, routes: Record<Entity, Handler>) {
  return async (req: Request, path: string) => {
    if (req.method !== 'POST') return allowed('POST')
    if (path === 'export') {
      const roots = (await req.json().catch(() => null))?.refs
      if (!Array.isArray(roots) || !roots.length || roots.length > 50 || !roots.every(valid)) return badBody()
      const files: Record<string,Uint8Array> = {}
      const records = new Map<string,Ref>()
      const pending = new Set<string>()
      let size = 0
      async function visit({ entity, id }: Ref): Promise<boolean> {
        if (records.has(id)) return records.get(id)?.entity === entity
        if (pending.has(id) || records.size + pending.size >= 100) return false
        pending.add(id)
        const result = await routes[entity](new Request(req.url.split('?')[0]), id)
        if (!result.ok) return false
        const row = (await result.json())[rowKey(entity)]
        const data = Object.fromEntries(Object.entries(row).filter(([key]) => !meta.has(key) && !omit.includes(key)))
        const todo = omit.filter(key => row[key] !== undefined || key === 'apiKey' && row.hasApiKey === 1 || key === 'sandboxKey' && row.hasSandboxKey === 1)
          .map(key => 'Configure ' + key + ' after import.')
        if (data.llmRouter) delete data.llmRouter
        const deps = dependencies(data)
        for (const dep of deps) if (!await visit(dep)) return false
        const entry = { entity, id, path: folder({entity,id}), dependsOn: deps.map(d => d.id) }
        const raw = encode(data)
        size += raw.length
        if (size > limit) return false
        files[entry.path + '/record.json'] = raw
        files[entry.path + '/manifest.json'] = encode({ ...entry, todo })
        records.set(id, entry)
        pending.delete(id)
        return true
      }
      for (const root of roots) if (!await visit(root)) return json({ error: 'unavailable-dependency' }, 409)
      files['bundle.json'] = encode({ formatVersion: 1, editorVersion: 1, exportedAt: new Date().toISOString(),
        roots: roots.map(({id,entity}) => ({id,entity})), records: [...records.values()] })
      const bytes = zipSync(files, { level: 0 })
      if (bytes.length > limit) return json({ error: 'archive-too-large' }, 413)
      return new Response(new Uint8Array(bytes), { headers: { ...headers, 'content-type': 'application/zip',
        'content-disposition': 'attachment; filename="editors.zip"', 'x-bundle-records': String(records.size),
        'x-bundle-roots': String(roots.length) } })
    }
    if (path === 'import/plan') {
      const file = (await req.formData().catch(() => null))?.get('file')
      if (!(file instanceof File) || file.size > limit) return badBody()
      let entries: Entry[]
      try { entries = decode(new Uint8Array(await file.arrayBuffer())) } catch { return badBody() }
      const stagingId = randomUUID()
      await db.data.items.create({ id: stagingId, entityName: 'EditorImport', partitionKey: org, organizationId: org,
        ownedBy: owner, solutionId, expiresAt: Date.now() + 1800000, ttl: 1800, entries })
      const records = entries.map(r => ({ sourceId: r.id, entity: r.entity, entityType: r.data.entityType,
        name: String(r.data.name ?? r.entity), root: r.root, todo: r.todo, action: 'copy', choices: ['copy','skip'],
        state: 'new', reason: 'Create a separate copy without credentials or local connections.' }))
      return json({ stagingId, plan: { records, problems: [], conflicts: 0 } })
    }
    if (path !== 'import') return missing()
    const input = await req.json().catch(() => null)
    if (!input || typeof input.stagingId !== 'string' || !uuidPattern.test(input.stagingId)) return badBody()
    const item = db.data.item(input.stagingId, org)
    const { resource: stage } = await item.read<{ entityName: string; organizationId: string; ownedBy: string; solutionId?: string
      expiresAt: number; _etag: string; entries: Entry[] }>()
    if (stage?.entityName !== 'EditorImport' || stage.organizationId !== org || stage.ownedBy !== owner ||
        stage.solutionId !== solutionId || stage.expiresAt < Date.now()) return json({ error: 'expired' }, 410)
    if (!objectWith(input.decisions, stage.entries.map(e => e.id)) ||
        Object.values(input.decisions).some(a => a !== 'copy' && a !== 'skip')) return badBody()
    await item.delete(condition(stage))
    const ids = new Map<string,string>(), outcomes = []
    const summary = { imported: 0, updated: 0, skipped: 0, failed: 0, droppedReferences: 0 }
    for (const r of stage.entries) {
      const info = { entity: r.entity, root: r.root, name: String(r.data.name ?? r.entity), todo: r.todo }
      if (input.decisions[r.id] === 'skip') {
        summary.skipped++
        outcomes.push({ ...info, status: 'skipped', action: 'skip' })
        continue
      }
      if (dependencies(r.data).every(d => ids.has(d.id))) {
        const result = await routes[r.entity](new Request(req.url.split('?')[0], { method: 'POST', body: JSON.stringify(remap(r, ids)) }))
        if (result.ok) {
          const id = (await result.json())[rowKey(r.entity)].id
          ids.set(r.id, id)
          summary.imported++
          outcomes.push({ ...info, status: 'imported', action: 'copy', id })
          continue
        }
      }
      summary.failed++
      outcomes.push({ ...info, status: 'failed', detail: 'Invalid settings or missing dependency.' })
    }
    return json({ outcomes, problems: [], summary })
  }
}
