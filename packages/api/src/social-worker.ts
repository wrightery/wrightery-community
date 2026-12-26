// Only the Wrightery Task Worker imports this entry point. The queue carries an ID, never a URL or credential.
import { CosmosClient, type Container } from '@azure/cosmos'
import { active, isUser, type RecordHeader } from './credentials.js'
import { credits, FAILED, HELD, SETTLED, SUCCEEDED } from './credits.js'
import { condition } from './responses.js'
import { networks, price, providerLimit, type Job } from './social-topic.js'

export function socialRequest(job: Pick<Job, 'createdAt'|'network'|'days'|'topic'|'about'|'minScore'>) {
  const network = networks[job.network]
  const end = new Date(job.createdAt)
  const since = new Date(end.getTime() - job.days * 86400000).toISOString()
  const startSeconds = Math.floor(Date.parse(since) / 1000)
  const week = job.days <= 7, today = job.days === 1
  const paths = { x:'twitter/search/tweets', reddit:'reddit/search', youtube:'youtube/search',
    instagram:'instagram/search/reels', tiktok:'tiktok/search', hackernews:'hackernews/search' }
  const url = new URL('https://www.socialcrawl.dev/v1/' + paths[network])
  const params: Record<string,string> = { query:job.topic, relevant_to:job.about, relevance:'filter',
    relevance_threshold:'0.5', max_pages:'3', max_credits:String(providerLimit) }
  switch (network) {
    case 'x':
      // Apply the window in X's index before ranking. Keep the provider and local date checks too.
      if (!/(?:^|\s)since(?:_time)?:/i.test(job.topic)) params.query += ' since_time:' + startSeconds
      Object.assign(params, { sort:'top', since })
      break
    case 'reddit': Object.assign(params, { sort:'top', since, timeframe:today ? 'day' : week ? 'week' : 'month' }); break
    case 'youtube': Object.assign(params, { sortBy:'popular', uploadDate:today ? 'today' : week ? 'this_week' : 'this_month' }); break
    case 'instagram': {
      // This feed includes views. A month hint steers retrieval without changing the relevance test or exact cutoff.
      const month = end.toLocaleDateString('en-US', { month:'long', year:'numeric', timeZone:'UTC' })
      if (!/\b(?:19|20)\d\d\b/.test(job.topic)) params.query += ' ' + month
      Object.assign(params, { sort_rows:'views', since })
      break
    }
    case 'tiktok': Object.assign(params, { sort_by:'most-liked', date_posted:today ? 'yesterday' : week ? 'this-week' : 'this-month', limit:'30' }); break
    case 'hackernews':
      params.numericFilters = 'created_at_i>' + startSeconds
      if (job.minScore !== undefined) params.numericFilters += ',points>=' + job.minScore
      break
  }
  url.search = new URLSearchParams(params).toString()
  return url
}

type Row = { computed?: { language?: string }; post?: { url?: string; published_at?: string; title?: string
  content?: { text?: string }; ext?: { title?: string; selftext?: string }
  engagement?: { views?: number; likes?: number; comments?: number; shares?: number } } }
type Feed = { data?: { items?: Row[]; walk?: { request_ids?: string[] } } }
function compact(rows: Row[], job: Job) {
  const end = Date.parse(job.createdAt), start = end - job.days * 86400000
  const network = networks[job.network], seen = new Set<string>()
  const number = (v?: number) => Number.isSafeInteger(v) ? v : undefined
  return rows.flatMap(row => {
    const p = row?.post, url = p?.url
    if (!p || typeof url !== 'string' || !/^https?:\/\//i.test(url) || url.length > 1500 || seen.has(url)) return []
    const time = Date.parse(p.published_at ?? '')
    if (!Number.isFinite(time) || time < start || time > end + 60000) return []
    if (network === 'youtube' && row.computed?.language && row.computed.language !== 'en') return []
    const text = (network === 'reddit' ? [p.ext?.title, p.ext?.selftext || p.content?.text].filter(Boolean).join(' — ')
      : p.content?.text || p.ext?.title || p.title)
    if (typeof text !== 'string' || !text.trim()) return []
    seen.add(url)
    const e = p.engagement ?? {}
    return [{ url, text:text.replace(/\s+/g,' ').slice(0,500), publishedAt:p.published_at,
      views:number(e.views), likes:number(e.likes), comments:number(e.comments), shares:number(e.shares) }]
  }).sort((a,b) => (b.views ?? b.likes ?? 0) - (a.views ?? a.likes ?? 0))
}

export async function runSocial(data: Container, key: string, org: string, member: string, id: string, signal: AbortSignal, send = fetch) {
  const item = data.item(id, org)
  const { resource: job } = await item.read<Job>()
  if (!job || job.entityName !== 'SocialSearch' || job.organizationId !== org || job.partitionKey !== org ||
      job.ownedBy !== member || !Number.isFinite(job.unitUsd) || job.unitUsd <= 0 || !networks[job.network]) return false
  if (job.status === 1 || job.status === -1) return job.status === 1
  const pay = credits(data, org, member, job.solutionId)
  const invoice = await pay.read(job.actionId)
  if (!invoice || invoice.actorUserId !== member || invoice.ownerId !== id || invoice.ownerEntityName !== 'SocialSearch') return false
  let current: Job = job
  async function write(fields: Partial<Job>) {
    const { resource } = await item.replace<Job>({ ...current, ...fields, updatedAt:new Date().toISOString() }, condition(current))
    if (!resource) throw Error('Social search update failed')
    current = resource
  }
  if (job.status === 0) {
    if (invoice.status !== HELD) return false
    const [user, tenant] = await Promise.all([member, org].map(id => data.item(id,org).read<RecordHeader>().then(r => r.resource)))
    if (!active(user,org,member) || !isUser(user) || !active(tenant,org,org) || tenant.entityName !== 'Organization' ||
        Date.now() - Date.parse(job.createdAt) > 60000) {
      await write({ status:-1 })
      await pay.release(job.actionId)
      return false
    }
    // Claim once before spending. A repeated delivery can finish an invoice but cannot repeat a paid call.
    await write({ status:2 })
    let units = 0, result: Job['result']
    try {
      const response = await send(socialRequest(job), { headers:{ 'x-api-key':key, accept:'application/json' },
        redirect:'error', signal:AbortSignal.any([signal,AbortSignal.timeout(70000)]) })
      const charge = response.headers.get('x-credits-used')
      if (!charge || !Number.isFinite(+charge) || +charge < 0 || +charge > providerLimit) throw Error('Invalid provider usage')
      units = +charge
      if (response.ok) {
        const feed: Feed = await response.json()
        if (Array.isArray(feed.data?.items)) result = { posts:compact(feed.data.items,job), units, pages:feed.data.walk?.request_ids?.length }
      }
    } catch { /* Report failure without retaining a provider payload or request headers. */ }
    await write({ status:3, result:result ?? { posts:[], units }, ...(!result ? { failed:1 } : {}) })
  }
  if (current.status !== 3 || !current.result) return false
  const succeeded = current.failed !== 1
  if (invoice.status !== SETTLED) {
    if (invoice.status !== HELD) return false
    const charge = await pay.settle(job.actionId, [{ service:6, model:'socialcrawl/social-search', calls:1,
      usd:price(current.result.units, current.unitUsd) }], succeeded ? SUCCEEDED : FAILED)
    if ('status' in charge) throw Error('Settlement busy')
  }
  await write({ status:succeeded ? 1 : -1 })
  return succeeded
}

export function socialRunner(env: Record<string, string | undefined>) {
  const { DATABASE_URI:endpoint, DATABASE_KEY:key, DATABASE_ID:db, DATABASE_CONTAINER_ID_FOR_DATA:container,
    SOCIAL_CRAWL_API_KEY:token } = env
  if (!endpoint || !key || !db || !container || !token || !/^https:\/\/[a-z0-9-]+-(dev|prod)\.documents\.azure\.com(?::443)?\/?$/.test(endpoint))
    throw Error('Invalid social search worker configuration')
  const data = new CosmosClient({ endpoint, key }).database(db).container(container)
  return (org: string, member: string, id: string, signal: AbortSignal) => runSocial(data,token,org,member,id,signal)
}
