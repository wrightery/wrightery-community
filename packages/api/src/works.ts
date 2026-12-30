import { workDocuments } from './sources.js'
import { bookChapters, type BookOutline } from './book-chapters.js'
import { randomUUID } from 'node:crypto'
import { uuidPattern } from './credentials.js'
import { allowed, badBody, condition, empty, invalid, json, missing, objectWith, validTags, metadataText } from './responses.js'

import type { Database } from './store.js'
import { framesFolder } from './videos.js'
import { pageByChange, parsePage } from './paging.js'

const contexts = ['Article', 'Book', 'Post', 'Audio', 'Video', 'Template']
const kinds = [...contexts, 'Document']
const fields = ['id', 'entityName', 'entityType', 'name', 'instruction', 'tagline', 'description', 'tags', 'coverImageLight',
  'coverImageDark', 'visibility', 'publishAudience', 'createdAt', 'updatedAt']
type Row = { id: string; updatedAt: string; createdAt: string; entityName: string; entityType: string; name?: string
  instruction?: string; tagline?: string; description?: string; tags?: string[]; coverImageLight?: string
  coverImageDark?: string; visibility?: number; publishAudience?: number }

function summary(row: Row) {
  const { id, entityName, entityType, name, instruction, tagline, description, createdAt, updatedAt } = row
  const light = row.coverImageLight
  return { id, entityName, entityType, title: name ?? '', idea: instruction ?? '', tagline, description, tags: row.tags,
    cover: light ? { light, dark: row.coverImageDark ?? light } : null,
    audience: row.visibility === 1 ? (row.publishAudience === 1 ? 1 : -1) : null, createdAt, updatedAt }
}

export function works(db: Database, org: string, owner: string, solutionId?: string) {
  return async (params: URLSearchParams) => {
    const requested = (params.get('entityTypes') ?? params.get('kinds'))?.split(',').map(k => k.trim()).filter(Boolean) ?? kinds
    if (requested.some(k => !kinds.includes(k))) return 'invalid-kinds'
    const page = parsePage(params, 200)
    if (typeof page === 'string') return page
    const q = params.get('q')?.trim().slice(0, 200) ?? ''
    const words = [...new Set(q.toLowerCase().split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean)
      .map(w => w.slice(0, 60)))].slice(0, 8)
    if (!requested.length || q && !words.length) return { works: [], next: null }
    const where = ['c.organizationId = @org', 'c.createdBy = @owner', 'NOT IS_DEFINED(c.garbageBinAt)',
      'IS_STRING(c.updatedAt)', 'ARRAY_CONTAINS(@kinds, c.entityType)',
      "((c.entityName = 'Context' AND c.entityType != 'Document') OR (c.entityName = 'Artifact' AND c.entityType = 'Document'))"]
    const args = [{ name: '@org', value: org }, { name: '@owner', value: owner },
      { name: '@kinds', value: kinds.filter(k => requested.includes(k)) }]
    if (solutionId) {
      where.push('(NOT IS_DEFINED(c.draftVersion) OR c.solutionId = @app)')
      args.push({ name: '@app', value: solutionId })
    } else where.push('(NOT IS_DEFINED(c.draftVersion) OR NOT IS_DEFINED(c.solutionId))')
    for (const [i, word] of words.entries()) {
      where.push(`(FullTextContains(c.searchTitle, @w${i}) OR FullTextContains(c.searchContent, @w${i}))`)
      args.push({ name: '@w' + i, value: word })
    }
    const result = await pageByChange<Row>(db, org, page, where, args, fields.map(k => 'c.' + k).join(', '))
    return { works: result.rows.map(summary), next: result.next }
  }
}

const limits = new Map(Object.entries({ title: 500, url: 2048, publisher: 300, author: 300, publishedAt: 40,
  accessedAt: 40, locator: 200, quote: 2000, contextDocumentId: 100, start: 40, checkedBy: 100,
  checkNote: 2000, addedBy: 100 }))

function validCitations(input: unknown): boolean {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length > 500 ||
      JSON.stringify(input).length > 500000) return false
  return Object.entries(input).every(([key, ref]) => {
    if (!/^[a-z0-9]{4,12}$/.test(key) || !objectWith(ref, [...limits.keys(), 'status']) ||
        typeof ref.title !== 'string' || !ref.title.trim()) return false
    for (const [name,value] of Object.entries(ref)) {
      if (name === 'status') {
        if (typeof value !== 'number' || ![0,1,-1,-2].includes(value)) return false
      } else if (typeof value !== 'string' || value.length > limits.get(name)!) return false
      else if (name === 'url' && !/^context:[\w-]{1,100}$/.test(value) &&
          !['http:', 'https:'].includes(URL.parse(value)?.protocol ?? '')) return false
    }
    return true
  })
}

type Slot = { key: string; content: string; updatedAt: string }
const languages = ['en','es','fr','de','pt','zh-Hans','ja','ko','hi','ar']
const display = new Intl.DisplayNames(['en'], { type: 'language' })
type Draft = Row & BookOutline & {
  mainLanguage?: string; slug?: string; coverImageThemed?: number; visibility?: number; publishAudience?: number
  webSites?: string[]; ownedBy: string; translationModel?: string
  partitionKey: string; organizationId: string; createdBy: string; _etag: string
  sourceIds?: string[]; draftVersion: number; solutionId?: string; writerId?: string; markdown?: string; citations?: unknown
  recordingId?: string; renderId?: string; memory?: { id: string; brief: Slot[]; notes: never[] }
}

function inputOf(value: unknown) {
  if (!objectWith(value,['entityName','entityType','title','idea','body','citations','tagline','description','tags','writerId'])) return
  const { entityName, entityType, title, idea, body, citations, tagline, description, tags, writerId } = value
  if (entityName !== (entityType === 'Document' ? 'Artifact' : 'Context') ||
      typeof entityType !== 'string' || !kinds.includes(entityType) || typeof title !== 'string' ||
      title.trim().length < 3 || title.trim().length > 160 ||
      idea !== undefined && (typeof idea !== 'string' || idea.trim().length > 10000) ||
      body !== undefined && (typeof body !== 'string' || body.length > 400000 || ['Book','Video'].includes(entityType)) ||
      citations !== undefined && !validCitations(citations) ||
      tagline !== undefined && (typeof tagline !== 'string' || tagline.trim().length > 200 || entityType !== 'Book') ||
      description !== undefined && (typeof description !== 'string' || description.trim().length > 2000) ||
      tags !== undefined && !validTags(tags) ||
      writerId != null && (entityType === 'Document' || typeof writerId !== 'string' || !uuidPattern.test(writerId))) return
  return { entityName, entityType, title: title.trim(), idea: idea?.trim(), body, citations, tagline: tagline?.trim(),
    description: description?.trim(), tags, writerId }
}

const newMemory = () => ({ id: randomUUID(), brief: [] as Slot[], notes: [] as never[] })
const tooLarge = () => json({ error: 'too-large' },413)
const exceedsLimit = (row: unknown) => Buffer.byteLength(JSON.stringify(row)) > 1900000
const collision = () => json({ error: 'id-taken' },409)

// Each private draft is a single conditional write, including its Markdown and brief.
// A separate conversion must import chapter-based works before the editor may replace them.
export function draft(db: Database, org: string, owner: string, solutionId?: string) {
  return async (req: Request, id: string, memory: boolean, key?: string, chapters = false, target?: string, documents = false) => {
    const { method } = req
    const article = new URL(req.url).pathname.replace(/\/$/,'').endsWith('/article')
    const saving = !documents && !chapters && !article && !memory && method === 'PUT'
    const item = db.data.item(id,org)
    const { resource: row } = await item.read<Draft>()
    if (row && (row.organizationId !== org || row.partitionKey !== org || row.id !== id ||
        row.createdBy !== owner || 'garbageBinAt' in row || !kinds.includes(row.entityType) ||
        row.entityName !== (row.entityType === 'Document' ? 'Artifact' : 'Context')))
      return saving ? collision() : missing()
    if (row && row.draftVersion === 1 && row.solutionId !== solutionId) return saving ? collision() : missing()
    if (row && row.draftVersion !== 1) return json({ error: 'conversion-required' },409)
    if (!row && !saving) return missing()
    if (documents && row) return workDocuments(db,row,req,target)
    if (chapters && row) return bookChapters(db,row,req,target)
    const now = new Date().toISOString()
    const detail = async (work: Draft) => {
      const chapterCount = work.outline?.length ?? 0
      const { cover, ...fields } = summary(work)
      return { work: { ...fields, ...(work.entityType === 'Document' ? {} : { cover, writerId: work.writerId }),
        ...(work.entityType === 'Book' ? { chapterCount, tagline: work.tagline ?? '',
          description: work.description ?? '' } : {}), body: work.markdown, citations: work.citations } }
    }
    if (article && row) {
      if (row.entityType !== 'Article') return missing()
      const fields = (r: Draft) => ({
        article: { slug: r.slug ?? '', description: r.description ?? '', tagline: r.tagline ?? '',
          mainLanguage: r.mainLanguage ?? 'en', translationModel: r.translationModel ?? '',
          coverImageLight: r.coverImageLight ?? '', coverImageDark: r.coverImageDark ?? '',
          coverImageThemed: r.coverImageThemed },
        system: { id, entityType: r.entityType, createdBy: owner, ownedBy: r.ownedBy,
          createdAt: r.createdAt, updatedAt: r.updatedAt, visibility: r.visibility, publishAudience: r.publishAudience },
      })
      if (method === 'GET') return json({ ...fields(row), webSites: row.webSites ?? [],
        languages: languages.map(value => ({ value, label: display.of(value) })),
        models: [{ value: '@default', label: 'Default Translation' }] })
      if (method !== 'PATCH') return allowed('GET, PATCH')
      if (row.visibility === 1) return json({ error: 'published' },409)
      const input = await req.json().catch(() => null)
      if (!objectWith(input,['description','tagline','mainLanguage','coverImageThemed']) || !Object.keys(input).length)
        return badBody()
      const { description, tagline, mainLanguage, coverImageThemed } = input
      if (description !== undefined && (typeof description !== 'string' || description.length > 2000) ||
          tagline !== undefined && (typeof tagline !== 'string' || tagline.length > 200) ||
          mainLanguage !== undefined && (typeof mainLanguage !== 'string' || !languages.includes(mainLanguage)) ||
          coverImageThemed !== undefined && (typeof coverImageThemed !== 'number' || ![-1,1].includes(coverImageThemed)))
        return badBody()
      const updated = { ...row, description: description ?? row.description, tagline: tagline ?? row.tagline,
        mainLanguage: mainLanguage ?? row.mainLanguage, coverImageThemed: coverImageThemed ?? row.coverImageThemed,
        searchContent: metadataText(description ?? row.description, row.tags), updatedAt: now, updatedBy: owner }
      if (exceedsLimit(updated)) return tooLarge()
      await item.replace(updated,condition(row))
      return json(fields(updated))
    }
    if (memory && row) {
      if (key && !/^[a-z][a-z0-9-]{0,39}$/.test(key)) return invalid()
      const current = row.memory ?? newMemory()
      let response: Response
      if (!key && method === 'GET') {
        if (!row.memory) await item.replace({ ...row, memory: current },condition(row))
        return json({ memory: current })
      }
      if (method === 'DELETE' && !key) {
        if (row.memory) await item.replace({ ...row, memory: undefined },condition(row))
        return json({ deleted: !!row.memory })
      }
      if (!key) return allowed('GET, DELETE')
      const previous = current.brief.find(slot => slot.key === key)
      const brief = current.brief.filter(slot => slot.key !== key)
      if (method === 'PUT') {
        const input: unknown = await req.json().catch(() => null)
        if (!objectWith(input,['content']) || typeof input.content !== 'string' || !input.content.trim() ||
            input.content.trim().length > 4000) return badBody()
        const content = input.content.trim()
        if (previous?.content === content) return json({ slot: previous, changed: false })
        const slot = { key, content, updatedAt: now }
        brief.unshift(slot)
        response = json({ slot, changed: true })
      } else if (method === 'DELETE') {
        if (!previous) return json({ cleared: false })
        response = json({ cleared: true })
      } else return allowed('PUT, DELETE')
      const changed = { ...row, memory: { ...current, brief } }
      if (exceedsLimit(changed)) return tooLarge()
      await item.replace(changed,condition(row))
      return response
    }
    if (method === 'GET' && row) return json(await detail(row))
    if (row && row.visibility === 1 && (saving || method === 'DELETE')) return json({ error: 'published' },409)
    if (method === 'DELETE' && row) {
      const { resources } = await db.data.items.query<string>({
        query: "SELECT TOP 1 VALUE c.id FROM c WHERE c.organizationId = @org AND c.ownerId = @id AND c.entityName != 'MemberChat'",
        parameters: [{ name: '@org', value: org }, { name: '@id', value: id }],
      }, { partitionKey: org }).fetchAll()
      if ((row.entityType === 'Video' && (row.renderId || row.recordingId)) || resources.length || row.outline?.length || row.coverImageLight || row.coverImageDark) return json({ error: 'cleanup-required' },409)
      // A video's reference pictures belong to it: they go first, so a failed delete never leaves them without it.
      if (row.entityType === 'Video' && db.sourceFiles) await db.sourceFiles.removePrefix(framesFolder(org,id))
      await item.delete(condition(row))
      return empty()
    }
    if (!saving) return allowed('GET, PUT, DELETE')
    const input = inputOf(await req.json().catch(() => null))
    if (!input) return badBody()
    if (row && input.entityType !== row.entityType) return json({ error: 'entity-type-mismatch' },409)
    const description = input.description ?? row?.description
    const tags = input.tags ?? row?.tags
    const record = {
      ...(row ?? { id, partitionKey: org, organizationId: org, ownedBy: owner, createdBy: owner,
        createdAt: now, entityName: input.entityName,
        entityType: input.entityType, solutionId, draftVersion: 1, memory: newMemory() }),
      name: input.title, instruction: input.idea ?? row?.instruction ?? '', updatedAt: now, updatedBy: owner,
      description, tags, tagline: input.tagline ?? row?.tagline, searchTitle: input.title,
      searchContent: metadataText(description, tags, input.entityType === 'Video' ? input.idea ?? row?.instruction : undefined),
      writerId: input.writerId === undefined ? row?.writerId : input.writerId ?? undefined,
      markdown: input.body ?? row?.markdown, citations: input.citations ?? row?.citations,
    }
    if (exceedsLimit(record)) return tooLarge()
    const result = row ? await item.replace(record,condition(row)) : await db.data.items.create(record)
    if (!result.resource) throw Error('Missing saved draft')
    return json(await detail(result.resource as Draft),row ? 200 : 201)
  }
}

// Search results have their own private storage. The editor's recent list reads metadata only.
export function ideaSearches(db: Database, org: string, owner: string) {
  return async (params: URLSearchParams) => {
    const asked = Number(params.get('limit') ?? 100)
    const limit = Number.isInteger(asked) && asked > 0 ? Math.min(100,asked) : 100
    const { resources } = await db.data.items.query({
      query: `SELECT TOP @limit c.id, c.title, c.data, c.resultSizeBytes, c.createdAt, c.updatedAt
        FROM c WHERE c.entityName = 'IdeaSearch' AND c.organizationId = @org AND c.createdBy = @owner
        AND NOT IS_DEFINED(c.garbageBinAt) ORDER BY c.createdAt DESC`,
      parameters: [{ name: '@limit', value: limit },{ name: '@org', value: org },{ name: '@owner', value: owner }],
    }, { partitionKey: org }).fetchAll()
    return { searches: resources }
  }
}
