import { catalog, findModel } from '@wrightery/models'
import { ACTIVITY_FIELDS } from './activity.js'
import { pageByTime, parsePage } from './paging.js'
import { allowed, invalid, json } from './responses.js'
import type { Database } from './store.js'

// The organization's usage (API 07): its history, every action that used its credits, newest first, a page at a time
// read by the database; and a summary of its recent spend, the latest actions added up by action, service, model and
// day. Every member of the organization reads both: neither names who did what (a member's own activity does).

export const USAGE_PAGE_MAX = 100
/** How many of the latest actions the summary adds up. */
export const SUMMARY_WINDOW = 500

type Entry = { model?: string; service?: number; usd?: number; credits?: number; calls?: number }
type Row = { id: string; createdAt: string; actionType?: number; credits?: number; usd?: number; breakdown?: Entry[] }
type Tenant = { id: string; name?: string; plan?: string; creditBalance?: number }

const finite = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : 0
const where = ["c.entityName = 'CreditUsage'", 'c.organizationId = @org', 'IS_STRING(c.createdAt)']

/** A model's name for a spend list: the catalog's, else one made from its ID (`openai/gpt-5.5` → "Gpt 5.5"). */
export function modelName(id: string) {
  const known = findModel(id)?.name
  if (known) return known
  const rest = id.includes('/') ? id.slice(id.indexOf('/') + 1) : id
  return rest.split('-').map(word => /^[a-z]/.test(word) ? word[0].toUpperCase() + word.slice(1) : word).join(' ')
}

/** The latest actions added up: totals, then by action type, service and model (richest first) and by day (oldest first). */
export function summarize(rows: Row[]) {
  const add = <K>(map: Map<K, { credits: number; usd: number; count: number }>, key: K, credits: number, usd: number) => {
    const now = map.get(key) ?? { credits: 0, usd: 0, count: 0 }
    map.set(key, { credits: now.credits + credits, usd: now.usd + usd, count: now.count + 1 })
  }
  const actions = new Map<number, { credits: number; usd: number; count: number }>()
  const services = new Map<number, { credits: number; usd: number; count: number }>()
  const days = new Map<string, { credits: number; usd: number; count: number }>()
  const models = new Map<string, { credits: number; usd: number; calls: number }>()
  let credits = 0, usd = 0
  for (const row of rows) {
    const [c, u] = [finite(row.credits), finite(row.usd)]
    credits += c
    usd += u
    add(actions, finite(row.actionType), c, u)
    add(days, row.createdAt.slice(0, 10), c, u)
    for (const entry of row.breakdown ?? []) {
      add(services, finite(entry.service), finite(entry.credits), finite(entry.usd))
      if (typeof entry.model !== 'string' || !entry.model) continue
      const model = models.get(entry.model) ?? { credits: 0, usd: 0, calls: 0 }
      models.set(entry.model, { credits: model.credits + finite(entry.credits), usd: model.usd + finite(entry.usd), calls: model.calls + finite(entry.calls) })
    }
  }
  // Richest first; a tie in the order of its code or model ID, so the same spend always reads the same.
  const richest = <T extends { credits: number }>(list: T[], key: (item: T) => number | string) =>
    list.sort((a, b) => b.credits - a.credits || (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0))
  return {
    credits, usd, count: rows.length,
    byActionType: richest([...actions].map(([actionType, total]) => ({ actionType, ...total })), item => item.actionType),
    byService: richest([...services].map(([service, total]) => ({ service, credits: total.credits, usd: total.usd })), item => item.service),
    byModel: richest([...models].map(([model, total]) => ({ model, name: modelName(model), ...total })), item => item.model),
    byDay: [...days].map(([date, total]) => ({ date, credits: total.credits, usd: total.usd })).sort((a, b) => a.date.localeCompare(b.date)),
  }
}

export function usage(db: Database, org: string) {
  const parameters = [{ name: '@org', value: org }]
  return async (request: Request, part: 'history' | 'summary') => {
    if (request.method !== 'GET') return allowed('GET')
    const params = new URL(request.url).searchParams
    if (part === 'summary') {
      if (params.size) return invalid()
      const [{ resource: tenant }, { resources: rows }] = await Promise.all([
        db.data.item(org, org).read<Tenant>(),
        db.data.items.query<Row>({
          query: `SELECT TOP @count c.id, c.actionType, c.credits, c.usd, c.breakdown, c.createdAt FROM c WHERE ${where.join(' AND ')}
            ORDER BY c.createdAt DESC`,
          parameters: [...parameters, { name: '@count', value: SUMMARY_WINDOW }],
        }, { partitionKey: org }).fetchAll(),
      ])
      const summary = summarize(rows)
      const balance = finite(tenant?.creditBalance)
      // The gauge measures the balance against itself plus the window's spend: about what the window began with.
      return json({ organizationId: org, ...(tenant?.name ? { name: tenant.name } : {}), plan: tenant?.plan ?? 'free', balance,
        poolTotal: balance + summary.credits, creditsPerUsd: catalog.creditsPerUsd, summary })
    }
    for (const key of params.keys()) {
      if (!['limit', 'after'].includes(key) || params.getAll(key).length !== 1) return invalid()
    }
    const page = parsePage(params, USAGE_PAGE_MAX)
    if (typeof page === 'string') return json({ error: page }, 400)
    if (!params.has('limit')) page.limit = 50
    const { rows, next } = await pageByTime<Row>(db, org, page, where, parameters, ACTIVITY_FIELDS.map(k => 'c.' + k).join(', '), 'createdAt')
    return json({ usage: rows, next })
  }
}
