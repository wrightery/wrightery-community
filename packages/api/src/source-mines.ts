import type { Database } from './store.js'
import { allowed, badBody, condition, empty, json, missing, objectWith } from './responses.js'

const text = (value: unknown, max: number) => typeof value === 'string' && !!value.trim() && value.length <= max
function valid(value: unknown) {
  if (!objectWith(value, ['revision','section','sourcePoint','topics']) ||
      typeof value.revision !== 'string' || !/^[0-9a-f]{64}$/.test(value.revision) ||
      'section' in value && (!Number.isSafeInteger(value.section) || Number(value.section) < 0) ||
      'sourcePoint' in value && !text(value.sourcePoint,4000) ||
      !Array.isArray(value.topics) || value.topics.length > 8) return false
  return value.topics.every(t => objectWith(t,['kind','title','hook','passages']) &&
    Number.isInteger(t.kind) && Number(t.kind) >= 0 && Number(t.kind) <= 6 &&
    text(t.title,120) && text(t.hook,600) && Array.isArray(t.passages) &&
    t.passages.length > 0 && t.passages.length <= 3 && t.passages.every(p => text(p,300)))
}

type Saved = { entityName: string; organizationId: string; ownedBy: string; solutionId?: string
  sourceId: string; result: unknown; createdAt: string; updatedAt: string; _etag: string }

// A member's last successful selection list. A source id is a personal bookmark, never a grant to read its source.
export function sourceMines(db: Database, organizationId: string, userId: string, solutionId?: string) {
  return async (req: Request, sourceId: string) => {
    const id = ['mine',solutionId ?? '',userId,sourceId].join(':')
    const item = db.data.item(id,organizationId)
    const { resource: old } = await item.read<Saved>()
    if (old && (old.entityName !== 'SourceMiningResult' || old.sourceId !== sourceId ||
        old.organizationId !== organizationId || old.solutionId !== solutionId || old.ownedBy !== userId)) return missing()
    if (req.method === 'GET') return json(old ? { result:old.result, savedAt:old.updatedAt } : {})
    if (req.method === 'DELETE') {
      if (old) await item.delete(condition(old))
      return empty()
    }
    if (req.method !== 'PUT') return allowed('GET, PUT, DELETE')
    const result: unknown = await req.json().catch(() => null)
    if (!valid(result)) return badBody()
    const updatedAt = new Date().toISOString()
    const row = { id, partitionKey:organizationId, organizationId, ...(solutionId ? {solutionId} : {}),
      entityName:'SourceMiningResult', sourceId, result, ownedBy:userId, createdBy:userId, modifiedBy:userId,
      createdAt:old?.createdAt ?? updatedAt, updatedAt }
    try {
      if (old) await item.replace(row, condition(old))
      else await db.data.items.create(row)
    } catch (e) {
      if ([409,412].includes((e as {code:number}).code)) return json({error:'result-changed'},409)
      throw e
    }
    return json({ savedAt:updatedAt })
  }
}
