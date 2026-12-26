import { randomUUID } from 'node:crypto'
import { ACTION_OTHER, credits, creditsFor } from './credits.js'
import { allowed, condition, invalid, json, missing, objectWith } from './responses.js'
import type { Database } from './store.js'

export const networks = ['x', 'reddit', 'youtube', 'instagram', 'tiktok', 'hackernews'] as const
export const providerLimit = 12
export const price = (units: number, unitUsd: number) => Number((units * unitUsd).toFixed(6))
export type Job = {
  id: string; entityName: 'SocialSearch'; organizationId: string; partitionKey: string; ownedBy: string; solutionId?: string
  createdAt: string; updatedAt: string; network: number; topic: string; about: string; days: number; minScore?: number; actionId: string; _etag: string
  unitUsd: number; status: number; failed?: number; result?: { posts: unknown[]; pages?: number; units: number }
}

export function socialTopic(db: Database, org: string, member: string, solutionId?: string, unitUsd = 0.0076) {
  const pay = credits(db.data, org, member, solutionId)
  return async (request: Request, id?: string) => {
    if (id) {
      if (request.method !== 'GET') return allowed('GET')
      const item = db.data.item(id, org)
      const { resource: job } = await item.read<Job>()
      if (!job || job.entityName !== 'SocialSearch' || job.partitionKey !== org || job.organizationId !== org ||
          job.ownedBy !== member || job.solutionId !== solutionId) return missing()
      if (job.status === 1 && job.result) {
        const { posts, pages } = job.result
        const bill = await pay.read(job.actionId)
        if (!bill || bill.actorUserId !== member || bill.ownerId !== id || bill.credits === undefined)
          return json({ error: 'social-charge-unavailable' }, 503)
        return json({ id, status: 1, actionId: job.actionId, posts, pages, credits: bill.credits })
      }
      if (job.status === -1) return json({ error: 'social-search-failed' }, 502)
      if (Date.now() - Date.parse(job.createdAt) > 150_000 && job.status !== 3) {
        await item.replace({ ...job, status: -1 }, condition(job))
        await pay.release(job.actionId)
        return json({ error: 'social-search-expired' }, 504)
      }
      return json({ id, status: 0 }, 202)
    }
    if (request.method !== 'POST') return allowed('POST')
    const body = await request.json().catch(() => undefined)
    if (!objectWith(body, ['network','topic','about','days','minScore'])) return invalid()
    const { network, topic, about, days, minScore } = body
    if (typeof network !== 'number' || !Number.isInteger(network) || !networks[network] ||
        (minScore !== undefined && (networks[network] !== 'hackernews' || typeof minScore !== 'number' ||
          !Number.isSafeInteger(minScore) || minScore < 1)) ||
        typeof days !== 'number' || ![1,3,7,30].includes(days) ||
        typeof topic !== 'string' || !topic.trim() || topic.length > 160 ||
        typeof about !== 'string' || !about.trim() || about.length > 200) return invalid()
    if (!db.enqueueSocial) return json({ error: 'social-search-unavailable' }, 503)
    const jobId = randomUUID(), actionId = randomUUID(), now = new Date().toISOString()
    const limit = creditsFor(price(providerLimit, unitUsd))
    const hold = await pay.hold(actionId, ACTION_OTHER, limit, limit, { entityName: 'SocialSearch', id: jobId })
    if ('status' in hold) return json(hold, hold.status)
    try {
      await db.data.items.create({ id: jobId, entityName: 'SocialSearch', partitionKey: org, organizationId: org,
        ownedBy: member, createdBy: member, ownedAt: now, createdAt: now, updatedBy: member, updatedAt: now,
        solutionId, unitUsd, network, topic: topic.trim(), about: about.trim(), days, minScore, actionId, status: 0, ttl: 86400 })
      await db.enqueueSocial(jobId, org, member)
    } catch {
      // A timed-out queue write may have landed. Only cancel a job the worker hasn't claimed.
      const item = db.data.item(jobId, org)
      const { resource: job } = await item.read<Job>()
      if (job && job.status !== 0) return json({ id: jobId, status: 0 }, 202)
      if (job) await item.replace({ ...job, status: -1 }, condition(job))
      await pay.release(actionId)
      return json({ error: 'social-search-unavailable' }, 503)
    }
    return json({ id: jobId, status: 0 }, 202)
  }
}
