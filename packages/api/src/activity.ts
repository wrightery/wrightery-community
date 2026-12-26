import { pageByTime, parsePage } from './paging.js'
import { allowed, invalid, json } from './responses.js'
import type { Database } from './store.js'

// A member's activity (API 07): every action they started that used credits, newest first by when it began, a page at
// a time read by the database. A member reads their own; the organization's owner and its Admins read anyone's.

export const ACTIVITY_PAGE_MAX = 50

/** What a row shows: the CreditUsage record's own fields, each absent when it has no value. */
export const ACTIVITY_FIELDS = ['id', 'actionType', 'status', 'outcome', 'ownerEntityName', 'ownerId', 'title', 'credits', 'usd',
  'overshootCredits', 'breakdown', 'createdAt']

type Row = { id: string; createdAt: string }

export function activity(db: Database, org: string, userId: string, runsOrganization: () => Promise<boolean>) {
  return async (request: Request, target: string) => {
    if (request.method !== 'GET') return allowed('GET')
    const params = new URL(request.url).searchParams
    for (const key of params.keys()) {
      if (!['limit', 'after'].includes(key) || params.getAll(key).length !== 1) return invalid()
    }
    // The organization's people are visible to every member, so refusing reveals nothing about who exists.
    if (target !== userId && !await runsOrganization()) return json({ error: 'forbidden' }, 403)
    const page = parsePage(params, ACTIVITY_PAGE_MAX)
    if (typeof page === 'string') return json({ error: page }, 400)
    const where = ["c.entityName = 'CreditUsage'", 'c.organizationId = @org', 'c.actorUserId = @actor', 'IS_STRING(c.createdAt)']
    const { rows, next } = await pageByTime<Row>(db, org, page, where,
      [{ name: '@org', value: org }, { name: '@actor', value: target }], ACTIVITY_FIELDS.map(k => 'c.' + k).join(', '), 'createdAt')
    return json({ activity: rows, next })
  }
}
