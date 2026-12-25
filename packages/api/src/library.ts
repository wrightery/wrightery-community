import type { Database } from './store.js'
import { chapterRows, excerpt, limitedTo, publishedKinds as kinds, publishingSite, settingList, shownDark,
  splitList } from './published.js'

type Card = { id: string; slug?: string; kind: string; name: string; tagline?: string; description?: string
  coverImageLight?: string; coverImageDark?: string; coverImageThemed?: number; mainLanguage?: string
  publishedAt: string; updatedAt: string; subscriptions?: string[]; outline?: Parameters<typeof excerpt>[1] }
const kind = 'c.entityType'

// A site's organization key can only list outward-facing cards assigned to that site.
export function library(db: Database, org: string) {
  return async (params: URLSearchParams) => {
    const page = Math.max(1, Number.parseInt(params.get('page') ?? '1',10) || 1)
    const pageSize = Math.min(1000, Math.max(1, Number.parseInt(params.get('pageSize') ?? '25',10) || 25))
    const search = params.get('q')?.trim() ?? ''
    const count = !search && params.get('count') === '1'
    const chapters = params.get('chapters') === '1'
    const empty = count ? { count: 0 } : { pieces: [], page, pageSize, kinds: [], hasMore: false }
    const site = await publishingSite(db, org, params.get('site'))
    if (!site) return empty
    const subscriptions = await settingList(db,org,'setting-subscriptions','Subscriptions','names')
    const held = splitList(params.get('subscriptions') ?? '')
    const selected = params.get('kinds')?.split(',') ?? kinds
    const where = [
      'c.organizationId = @org', "c.entityName = 'Context'", 'c.visibility = 1', 'NOT IS_DEFINED(c.garbageBinAt)',
      'c.publishAudience = 1',
      'ARRAY_CONTAINS(c.webSites, @site)', `ARRAY_CONTAINS(@kinds, ${kind})`,
    ]
    const parameters: { name: string; value: string | string[] | number }[] = [
      { name: '@org', value: org }, { name: '@site', value: site },
    ]
    if (params.has('subscriptions')) {
      where.push('(NOT IS_DEFINED(c.subscriptions) OR EXISTS(SELECT VALUE s FROM s IN c.subscriptions WHERE ARRAY_CONTAINS(@plans,s)))')
      parameters.push({ name: '@plans', value: subscriptions.filter(s => held.includes(s.toLowerCase())) })
    }
    const predicate = where.join(' AND ')
    const filtered = kinds.filter(k => selected.includes(k))
    const query = async <T>(fields: string, types: string[], paged = false) => {
      const args = [...parameters, { name: '@kinds', value: types }]
      if (paged) args.push({ name: '@skip', value: (page - 1) * pageSize }, { name: '@take', value: pageSize + 1 })
      const order = paged ? ' ORDER BY c.publishedAt DESC OFFSET @skip LIMIT @take' : ''
      const result = await db.data.items.query<T>({
        query: `SELECT ${fields} FROM c WHERE ${predicate}${order}`, parameters: args,
      }, { partitionKey: org }).fetchAll()
      return result.resources
    }
    if (count) return { count: (await query<number>('VALUE COUNT(1)', filtered))[0] ?? 0 }
    const card = (row: Card) => ({
      key: row.slug || row.id, kind: row.kind, title: row.name, tagline: row.tagline || undefined,
      description: row.description || undefined, coverImageLight: row.coverImageLight,
      coverImageDark: shownDark(row.coverImageDark, row.coverImageThemed),
      mainLanguage: row.mainLanguage, publishedAt: row.publishedAt, updatedAt: row.updatedAt,
      subscriptions: limitedTo(row, subscriptions), audience: 1,
    })
    // Each listed Post carries its opening text: one chapter query for the Posts on the page.
    const withExcerpts = async <T extends { kind: string }>(rows: Card[], cards: T[]) => {
      const posts = rows.filter(r => r.kind === 'Post')
      if (!posts.length) return cards
      const bodies = await chapterRows(db, org, 'Post', posts.map(p => p.id))
      const text = new Map(posts.map(p => [p.id, excerpt(bodies.filter(b => b.ownerId === p.id), p.outline,
        p.mainLanguage || 'en')]))
      return cards.map((c, i) => rows[i]?.kind === 'Post' && text.get(rows[i]!.id) ? { ...c, excerpt: text.get(rows[i]!.id) } : c)
    }
    const fields = `c.id, c.slug, ${kind} AS kind, c.name, c.tagline, c.description, c.coverImageLight,
      c.coverImageDark, c.coverImageThemed, c.mainLanguage, c.publishedAt, c.updatedAt, c.subscriptions, c.outline`
    type Chapter = { id: string; ownerId: string; ownerEntityName: string; title?: string
      updatedAt?: string; chapterIndex?: number }
    const chapterFilter = "c.organizationId = @org AND c.entityName = 'Chapter' AND NOT IS_DEFINED(c.garbageBinAt)"
    if (search) {
      const terms = [...new Set((search.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
        .filter(word => word.length >= 2))].slice(0,8)
      const result = { pieces: [], page: 1, pageSize: 0, hasMore: false, kinds: [] }
      if (!terms.length || !filtered.length) return result
      const words = terms.map((value,i) => ({ name: '@word' + i, value }))
      const args = words.map(w => w.name).join(', ')
      const ranked = async <T>(field: 'searchTitle' | 'searchContent', chapter = false) => {
        const select = chapter ? 'c.id, c.ownerId, c.ownerEntityName, c.title' : 'c.id'
        const filter = chapter ? chapterFilter + ' AND ARRAY_CONTAINS(@kinds, c.ownerEntityName)' : predicate
        return (await db.data.items.query<T>({
          query: `SELECT TOP 50 ${select} FROM c WHERE ${filter} AND FullTextContainsAll(c.${field}, ${args})
            ORDER BY RANK FullTextScore(c.${field}, ${args})`,
          parameters: [...(chapter ? [{ name: '@org', value: org }] : parameters),
            { name: '@kinds', value: filtered }, ...words],
        }, { partitionKey: org }).fetchAll()).resources
      }
      const [titles, descriptions, hits] = await Promise.all([
        ranked<{ id: string }>('searchTitle'), ranked<{ id: string }>('searchContent'),
        ranked<Chapter>('searchContent',true),
      ])
      const direct = new Set([...titles,...descriptions].map(row => row.id))
      const ids = [...new Set([...direct,...hits.map(hit => hit.ownerId)])]
      if (!ids.length) return result
      // Recheck publication, site and plan after ranking. A chapter alone never authorizes a card.
      const visible = (await db.data.items.query<Card>({
        query: `SELECT ${fields} FROM c WHERE ${predicate} AND ARRAY_CONTAINS(@ids, c.id)`,
        parameters: [...parameters, { name: '@kinds', value: filtered }, { name: '@ids', value: ids }],
      }, { partitionKey: org }).fetchAll()).resources
      const byId = new Map(visible.map(row => [row.id,row]))
      const found = ids.flatMap(id => {
        const row = byId.get(id)
        if (!row) return []
        if (direct.has(id)) return [{ row, card: card(row) }]
        const hit = hits.find(h => h.ownerId === id && h.ownerEntityName === row.kind)
        if (!hit) return []
        return [{ row, card: { ...card(row), match: row.kind === 'Book'
          ? { chapterId: hit.id, chapterTitle: hit.title ?? '' } : undefined } }]
      }).slice(0,50)
      const pieces = await withExcerpts(found.map(f => f.row), found.map(f => f.card))
      return { ...result, pieces, pageSize: pieces.length }
    }
    const [rows, present] = await Promise.all([
      query<Card>(fields, filtered, true),
      page === 1 && !chapters ? query<string>(`DISTINCT VALUE ${kind}`, kinds) : Promise.resolve<string[]>([]),
    ])
    const visible = rows.slice(0,pageSize)
    const ids = chapters ? visible.filter(r => r.kind === 'Book').map(r => r.id) : []
    const refs = new Map<string, { id: string; updatedAt?: string }[]>()
    if (ids.length) {
      const { resources } = await db.data.items.query<Chapter>({
        query: `SELECT c.id, c.ownerId, c.chapterIndex, c.updatedAt FROM c WHERE ${chapterFilter}
          AND c.ownerEntityName = 'Book' AND ARRAY_CONTAINS(@ids, c.ownerId)`,
        parameters: [{ name: '@org', value: org }, { name: '@ids', value: ids }],
      }, { partitionKey: org }).fetchAll()
      for (const row of resources.sort((a,b) => (a.chapterIndex ?? 0) - (b.chapterIndex ?? 0) || a.id.localeCompare(b.id))) {
        const list = refs.get(row.ownerId) ?? []
        list.push({ id: row.id, updatedAt: row.updatedAt })
        refs.set(row.ownerId,list)
      }
    }
    const cards = visible.map(row => chapters && row.kind === 'Book'
      ? { ...card(row), chapters: refs.get(row.id) ?? [] } : card(row))
    // A sitemap page needs only addresses, so its Posts skip the excerpt read.
    const pieces = chapters ? cards : await withExcerpts(visible, cards)
    return { pieces, page, pageSize, kinds: kinds.filter(k => present.includes(k)), hasMore: rows.length > pageSize }
  }
}
