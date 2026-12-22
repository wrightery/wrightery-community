import { randomUUID } from 'node:crypto'
import type { OperationInput } from '@azure/cosmos'
import { uuidPattern } from './credentials.js'
import { allowed, badBody, empty, json, missing, objectWith } from './responses.js'
import type { Database } from './store.js'

type Summary = {
  id: string; title: string; words: number; createdAt: string; updatedAt: string
  headerImageLight?: string; headerImageDark?: string
}
export type BookOutline = { outline?: Summary[] }
type Book = BookOutline & {
  id: string; organizationId: string; createdBy: string; entityType: string; solutionId?: string
  visibility?: number; _etag: string
}
type Body = {
  id: string; ownerId: string; ownerEntityName: string; organizationId: string; createdBy: string; partitionKey: string
  solutionId?: string; entityName: string; draftVersion: number; markdown: string; _etag: string
}

function validImage(value: unknown): value is string | null | undefined {
  return value == null || typeof value === 'string' && value.length <= 2048 && URL.parse(value)?.protocol === 'https:'
}

// The parent has already passed the draft's member, organization and application checks.
// Keep only summaries in reading order on it. A reorder never reads or rewrites chapter bodies.
export async function bookChapters(db: Database, book: Book, req: Request, target?: string) {
  if (book.entityType !== 'Book') return json({ error: 'not-a-book' },400)
  const { method } = req
  const { organizationId: org, createdBy: owner, solutionId, id } = book
  const outline = [...(book.outline ?? [])]
  const list = () => json({ chapters: outline.map((entry, chapterIndex) => ({ ...entry, chapterIndex })) })
  const now = new Date().toISOString()
  const commit = async (response: Response, body?: OperationInput) => {
    // A single Cosmos partition transaction protects against stale saves, reorders and parent deletion.
    const next = { ...book, outline, updatedAt: now, updatedBy: owner }
    const ops: OperationInput[] = [{ operationType: 'Replace', id, ifMatch: book._etag, resourceBody: next }]
    if (body) ops.push(body)
    if (Buffer.byteLength(JSON.stringify(ops)) > 1900000) return json({ error: 'too-large' },413)
    const result = await db.data.items.batch(ops,org)
    const codes = result.result?.map(r => r.statusCode) ?? []
    if (codes.some(code => [404,409,412].includes(code))) return json({ error: 'conflict' },409)
    if (codes.length !== ops.length || codes.some(code => code >= 300)) throw Error('Book transaction failed')
    return response
  }
  if (method !== 'GET' && book.visibility === 1) return json({ error: 'published' },409)
  if (!target && method === 'GET') return list()
  if (target === 'order') {
    if (method !== 'PUT') return allowed('PUT')
    const input = await req.json().catch(() => null)
    if (!objectWith(input,['ids']) || !Array.isArray(input.ids)) return badBody()
    const byId = new Map(outline.map(entry => [entry.id,entry]))
    const ids = input.ids
    if (ids.length !== outline.length || new Set(ids).size !== ids.length || ids.some(key => !byId.has(key))) return badBody()
    outline.splice(0,outline.length,...ids.map(key => byId.get(key)!))
    return commit(list())
  }
  let index = outline.length
  let stored: Body | undefined
  if (target) {
    if (!uuidPattern.test(target)) return missing()
    index = outline.findIndex(row => row.id === target)
    if (index < 0) return missing()
    if (!['GET','PUT','DELETE'].includes(method)) return allowed('GET, PUT, DELETE')
    const { resource } = await db.data.item(target,org).read<Body>()
    if (!resource || resource.id !== target || resource.organizationId !== org || resource.partitionKey !== org ||
        resource.ownerId !== id || resource.createdBy !== owner || resource.solutionId !== solutionId ||
        resource.entityName !== 'Chapter' || resource.ownerEntityName !== 'Book' ||
        resource.draftVersion !== 1 || 'garbageBinAt' in resource) return missing()
    stored = resource
    if (method === 'GET') return json({ chapter: { ...outline[index], chapterIndex: index, body: stored.markdown } })
    if (method === 'DELETE') {
      outline.splice(index,1)
      return commit(empty(),{ operationType: 'Delete', id: target })
    }
  } else if (method !== 'POST') return allowed('GET, POST')

  const input = await req.json().catch(() => null)
  if (!objectWith(input, target ? ['title','body','headerImageLight','headerImageDark'] : ['title','body','afterId']) ||
      target && !Object.keys(input).length) return badBody()
  const { title, body, afterId, headerImageLight, headerImageDark } = input
  if (title !== undefined && (typeof title !== 'string' || title.trim().length > 200) ||
      body !== undefined && (typeof body !== 'string' || body.length > 400000) ||
      !validImage(headerImageLight) || !validImage(headerImageDark)) return badBody()
  if (afterId !== undefined) {
    index = outline.findIndex(entry => entry.id === afterId) + 1
    if (!index) return badBody()
  }
  if (!target && outline.length >= 200) return json({ error: 'too-many-chapters' },409)
  const previous = target ? outline[index] : undefined
  const markdown = body ?? stored?.markdown ?? ''
  const entry: Summary = {
    id: target ?? randomUUID(), title: title?.trim() ?? previous?.title ?? '',
    words: markdown.match(/\S+/gu)?.length ?? 0, createdAt: previous?.createdAt ?? now, updatedAt: now,
    headerImageLight: headerImageLight === undefined ? previous?.headerImageLight : headerImageLight ?? undefined,
    headerImageDark: headerImageDark === undefined ? previous?.headerImageDark : headerImageDark ?? undefined,
  }
  outline.splice(index,target ? 1 : 0,entry)
  const resourceBody = {
    id: entry.id, ownerId: id, ownerEntityName: 'Book', entityName: 'Chapter', partitionKey: org, organizationId: org,
    createdBy: owner, ownedBy: owner, ...(solutionId ? { solutionId } : {}), draftVersion: 1, createdAt: entry.createdAt, updatedAt: now, markdown,
  }
  return commit(json({ chapter: { ...entry, chapterIndex: index, body: markdown } },target ? 200 : 201),
    stored ? { operationType: 'Replace', id: entry.id, ifMatch: stored._etag, resourceBody }
      : { operationType: 'Create', resourceBody })
}
