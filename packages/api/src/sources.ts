import { videoLink } from './video-url.js'
import { randomUUID } from 'node:crypto'
import { uuidPattern } from './credentials.js'
import { pageByChange, parsePage } from './paging.js'
import { allowed, badBody, condition, headers, invalid, json, missing, objectWith, validTags } from './responses.js'
import type { Database } from './store.js'

type Scope = { organizationId: string; createdBy: string; solutionId?: string }
type Work = Scope & { id: string; _etag: string; sourceIds?: string[]; visibility?: number }
type Source = Scope & {
  id: string; partitionKey: string; entityName: string; entityType: string; sourceVersion: number
  title: string; description?: string; tags?: string[]; createdAt: string; updatedAt: string; _etag: string
  status: number; filename?: string; sizeBytes?: number; documentId?: string; jobId?: string
  hostedFallback?: 1 | -1; videoVersion?: number; videoReady?: number; videoError?: string; transcriptTaskId?: string
  characters?: number; markdown?: string; url?: string
}
// The worker has its own wire format. Keep the library and its API on numeric status codes.
const state = { empty:0, ready:1, uploading:2, queued:3, pending:4, processing:5, failed:-1 } as const
const maxBytes = 50 * 1024 * 1024
async function readUpload(req: Request, size: number) {
  const length = req.headers.get('content-length')
  if (length && Number(length) !== size || !req.body || !Number.isSafeInteger(size) || size < 1 || size > maxBytes) return
  const reader = req.body.getReader()
  const bytes = Buffer.alloc(size)
  let offset = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) return offset === size ? bytes : undefined
    if (offset + value.length > size) {
      await reader.cancel()
      return
    }
    bytes.set(value,offset)
    offset += value.length
  }
}
const fields = 'c.id,c.title,c.description,c.tags,c.entityType,c.createdAt,c.updatedAt,c.status,c.filename,c.sizeBytes,c.documentId,c.characters,c.url,c.jobId,c.videoVersion,c.videoReady,c.videoError'
const isText = (s: Source) => ['TXT','MD','CSV'].includes(s.entityType)
const blob = (s: Source) => `${s.organizationId}/sources/${s.id}/original.${s.entityType.toLowerCase()}`
const unavailable = () => json({ error: 'storage-unavailable' },503)
const large = (row: unknown) => Buffer.byteLength(JSON.stringify(row)) > 1900000
const validTitle = (title: unknown): title is string => typeof title === 'string' && !!title.trim() && title.length <= 300

// Sharing is explicit. Legacy member-private rows and incomplete uploads never enter the library.
function scope({ organizationId, solutionId }: Scope) {
  const where = ["c.entityName = 'Source'", 'c.sourceVersion = 1', 'c.organizationId = @org',
    'c.partitionKey = @org', 'NOT IS_DEFINED(c.garbageBinAt)', 'c.status != 2',
    solutionId ? 'c.solutionId = @app' : 'NOT IS_DEFINED(c.solutionId)']
  const args = [{ name: '@org', value: organizationId }, ...(solutionId ? [{ name:'@app',value:solutionId }] : [])]
  return { where, args }
}

export async function lookup(db: Database, actor: Scope, id: string) {
  const { organizationId: org, solutionId } = actor
  const { resource: s } = await db.data.item(id,org).read<Source>()
  if (s && s.id === id && s.organizationId === org && s.partitionKey === org && s.sourceVersion === 1 &&
      s.entityName === 'Source' && s.solutionId === solutionId && !('garbageBinAt' in s) &&
      (s.status !== state.uploading || s.createdBy === actor.createdBy)) return s
}

function describe(s: Source) {
  const { id,title,description,tags,entityType,filename,sizeBytes,createdAt,updatedAt,status,url,jobId } = s
  return { id,title,description,tags,entityType,filename,sizeBytes,createdAt,updatedAt,status,url,jobId,...(s.videoError ? {error:s.videoError} : {}) }
}

function document(s: Source) {
  const type = s.videoVersion ? 'video' : s.filename ? 'upload' : s.url ? s.entityType.toLowerCase() : 'text'
  return { id:s.id, title:s.title, createdAt:s.createdAt, status:s.status, entityType:s.entityType,
    characters:s.characters ?? s.sizeBytes ?? 0, chunks:0, source:{ type,fileName:s.filename,url:s.url } }
}

// Worker state lives on Document. Resolve it in one partition query per page, never one read per row.
async function statuses(db: Database, org: string, rows: Source[]) {
  const ids = rows.flatMap(r => r.documentId && r.status === state.queued &&
    (!r.videoVersion || r.videoReady === 1) ? [r.documentId] : [])
  if (!ids.length) return
  const docs = await db.data.items.query<{id:string;ownerId:string;ragStatus:string}>({
    query: "SELECT c.id,c.ownerId,c.ragStatus FROM c WHERE c.organizationId=@org AND c.entityName='Document' AND c.ownerEntityName='Source' AND ARRAY_CONTAINS(@ids,c.id)",
    parameters:[{name:'@org',value:org},{name:'@ids',value:ids}],
  },{partitionKey:org}).fetchAll()
  const byId = new Map(docs.resources.map(d => [d.id,d]))
  for (const s of rows) {
    const d = s.documentId && byId.get(s.documentId)
    if (d && d.ownerId === s.id && Object.hasOwn(state,d.ragStatus))
      s.status = state[d.ragStatus as keyof typeof state]
  }
}

type VideoOwner = { id: string; entityName?: string; entityType?: string; draftVersion?: number; organizationId?: string; partitionKey?: string;
  ownedBy?: string; createdBy?: string; solutionId?: string; garbageBinAt?: string; _etag: string
  referenceFrames?: { taskId: string; sourceId: string; requestedAt: string } }

/**
 * Reference pictures (Gary, 2026-12-30): `frames: { ownerEntityName: 'Video', ownerId }` asks for one picture per shot
 * besides the text analysis. They always belong to a record, so no file is left behind: the owner must be the
 * member's own Video, its folder holds them, and deleting the video deletes them. Without `frames`, a link is analysed
 * to text only, as before.
 */
async function videoOwner(db: Database, actor: Scope, frames: unknown): Promise<VideoOwner | Response> {
  const wrong = () => json({error:'frames-owner-required',message:'Pictures need the video they belong to.'},400)
  if (!objectWith(frames,['ownerEntityName','ownerId']) || frames.ownerEntityName !== 'Video' ||
      typeof frames.ownerId !== 'string' || !uuidPattern.test(frames.ownerId)) return wrong()
  const {resource:row} = await db.data.item(frames.ownerId,actor.organizationId).read<VideoOwner>()
  if (!row || row.entityName !== 'Context' || row.entityType !== 'Video' || row.draftVersion !== 1 ||
      row.organizationId !== actor.organizationId || row.partitionKey !== actor.organizationId || row.ownedBy !== actor.createdBy ||
      row.createdBy !== actor.createdBy || row.solutionId !== actor.solutionId || 'garbageBinAt' in row)
    return json({error:'frames-owner-not-found',message:'Save the video before analysing a link for it.'},404)
  return row
}

/** Marks the run the owner wants (only its pictures are kept) and queues it. */
async function requestFrames(db: Database, owner: VideoOwner, sourceId: string) {
  const send = db.sourceFiles?.frames
  if (!send) return {status:'unavailable'}
  const taskId = randomUUID()
  const item = db.data.item(owner.id,owner.organizationId!)
  let row = owner
  for (let attempt = 0; ; attempt++) {
    try {
      row = (await item.replace({...row,referenceFrames:{taskId,sourceId,requestedAt:new Date().toISOString()}},condition(row))).resource as unknown as VideoOwner
      break
    } catch (error) {
      if ((error as {code?:number}).code !== 412 || attempt) throw error
      row = (await item.read<VideoOwner>()).resource ?? row
    }
  }
  try {
    await send(taskId,owner.organizationId!,owner.createdBy!,sourceId,owner.id)
    return {status:'pending'}
  } catch {
    return {status:'failed',message:'Pictures could not be queued. Analyze the link again.'}
  }
}

// The estimate and the reuse-only action must agree even for canonicalized Shorts links.
async function savedVideo(db: Database, actor: Scope, url: string) {
  const {where,args} = scope(actor)
  const {resources} = await db.data.items.query<Source>({
    query: 'SELECT TOP 1 * FROM c WHERE '+where.join(' AND ')+
      ' AND c.createdBy = @owner AND c.url = @url AND c.videoVersion = 1 AND c.videoReady = 1 AND c.status != -1',
    parameters:[...args,{name:'@owner',value:actor.createdBy},{name:'@url',value:url}],
  },{partitionKey:actor.organizationId}).fetchAll()
  return resources[0]
}

async function create(db: Database, actor: Scope, input: unknown): Promise<Source | Response> {
  if (!objectWith(input,['kind','name','mimeType','sizeBytes','title','description','markdown','authorized','url','hostedFallback','reuse','frames']) ||
      input.authorized !== true) return badBody()
  if ('frames' in input && input.kind !== 'video') return badBody()
  if ('reuse' in input && (input.kind !== 'video' || input.reuse !== 1 && input.reuse !== 2)) return badBody()
  if ('hostedFallback' in input && (input.kind !== 'video' || input.hostedFallback !== 1 && input.hostedFallback !== -1)) return badBody()
  const { kind, name, sizeBytes, description, markdown = '', url } = input
  const now = new Date().toISOString()
  const common = { ...actor, partitionKey:actor.organizationId, ownedBy:actor.createdBy, id:randomUUID(),
    entityName:'Source', sourceVersion:1, createdAt:now, updatedAt:now }
  if (kind === 'video' || kind === 'youtube' && !('markdown' in input)) {
    const link = videoLink(url)
    if (!link || kind === 'youtube' && link.entityType !== 'YouTube' || markdown !== '' ||
        input.title !== undefined && !validTitle(input.title)) return json({error:'invalid-video-url',
          message:'Enter a YouTube video, Instagram Reel or TikTok video link.'},400)
    if ('hostedFallback' in input && link.entityType === 'YouTube') return badBody()
    const owner = 'frames' in input ? await videoOwner(db,actor,input.frames) : undefined
    if (owner instanceof Response) return owner
    if (input.reuse === 1 || input.reuse === 2) {
      const saved = await savedVideo(db,actor,link.url)
      if(saved)return json({source:{...describe(saved),status:state.ready},
        ...(owner ? {frames:await requestFrames(db,owner,saved.id)} : {})})
      if(input.reuse===2)return json({message:'Saved analysis unavailable. Check the estimate before starting another analysis.'},409)
    }
    const source: Omit<Source,'_etag'> = { ...common,...link,
      ...(input.hostedFallback === 1 || input.hostedFallback === -1 ? {hostedFallback:input.hostedFallback} : {}),
      title:typeof input.title === 'string' ? input.title.trim() : link.url,
      videoVersion:1, documentId:randomUUID(), status:state.pending }
    return queueVideo(db,source,undefined,owner && (id => requestFrames(db,owner,id)))
  }
  let data
  if (kind === 'file') {
    if (!db.sourceFiles) return unavailable()
    if (typeof name !== 'string' || name.length > 300 || /[\\/\x00-\x1f]/.test(name) ||
        !/^.+\.(pdf|docx?|xlsx?|pptx|epub|md|txt|csv)$/i.test(name) ||
        typeof sizeBytes !== 'number' || !Number.isInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > maxBytes) return badBody()
    data = { filename:name, title:name.slice(0,name.lastIndexOf('.')), sizeBytes, status:state.uploading,
      entityType:name.split('.').pop()!.toUpperCase(), documentId:randomUUID() }
  } else {
    const media = kind === 'youtube' || kind === 'podcast'
    if ((!media && kind !== 'content') || !validTitle(input.title) || typeof markdown !== 'string' ||
        (description !== undefined && (typeof description !== 'string' || description.length > 4000)) ||
        (media && (typeof url !== 'string' || !/^https:\/\//.test(url) || url.length > 2000 || !markdown))) return badBody()
    data = { title:input.title.trim(), description, markdown, characters:markdown.length,
      status:markdown ? state.ready : state.empty, entityType:media ? kind === 'youtube' ? 'YouTube' : 'Podcast' : 'Content',
      ...(media ? { url } : {}) }
  }
  const row = { ...common,...data }
  if (large(row)) return json({error:'too-large'},413)
  return (await db.data.items.create(row)).resource as unknown as Source
}

async function queueVideo(db: Database, source: Omit<Source,'_etag'>, previous?: Source,
  frames?: (sourceId: string) => Promise<Record<string,unknown>>) {
  const send = db.sourceFiles?.video
  if (!send) return json({error:'video-unavailable',message:'Video analysis is not configured on this installation.'},503)
  const jobId = randomUUID()
  const doc = { ...source,jobId,transcriptTaskId:jobId,status:state.queued,videoError:undefined,updatedAt:new Date().toISOString() }
  const item = db.data.item(doc.id,doc.organizationId)
  const queued = (previous ? await item.replace(doc,condition(previous)) : await db.data.items.create(doc)).resource as unknown as Source
  try {
    await send(jobId,doc.organizationId,doc.createdBy,doc.id,doc.documentId!,randomUUID())
    return json({source:describe(queued),jobId,...(frames ? {frames:await frames(doc.id)} : {})},202)
  } catch {
    // A timeout can race a delivered job. Never overwrite a worker update.
    try { await item.replace({...queued,status:state.failed,videoError:'Could not queue video analysis.'},condition(queued)) }
    catch (error) { if ((error as {code?:number}).code !== 412) throw error }
    return json({error:'queue-unavailable',message:'Check the video in Sources before retrying.',sourceId:doc.id},503)
  }
}

async function dispatch(db: Database, s: Source) {
  const org = s.organizationId
  const jobId = randomUUID()
  const queued = (await db.data.item(s.id,org).replace({ ...s, status:state.queued, ...(s.videoVersion ? {} : {jobId}) },condition(s))).resource as unknown as Source
  try {
    await db.sourceFiles!.index(jobId,org,s.createdBy,s.id,s.documentId!)
    return queued
  } catch {
    return (await db.data.item(s.id,org).replace({ ...queued, status:state.failed },condition(queued))).resource as unknown as Source
  }
}

async function finish(db: Database, s: Source, bytes: Buffer): Promise<Source | Response> {
  if (!db.sourceFiles) return unavailable()
  if (s.status !== state.uploading) return s
  if (bytes.length !== s.sizeBytes || !bytes.length || bytes.length > maxBytes) return badBody()
  const org = s.organizationId
  const key = blob(s)
  const now = new Date().toISOString()
  const text = isText(s)
  const contentType = text ? 'text/plain' : s.entityType === 'PDF' ? 'application/pdf' : 'application/octet-stream'
  const indexing = db.sourceFiles.indexing
  const doc = { id:s.documentId!, organizationId:org, partitionKey:org, solutionId:s.solutionId, key,
    entityName:'Document', ownerEntityName:'Source', ownerId:s.id, createdBy:s.createdBy, ownedBy:s.createdBy,
    filename:s.filename, contentType, sizeBytes:s.sizeBytes, createdAt:now, updatedAt:now, ragStatus:'none' }
  await db.sourceFiles.put(key,bytes)
  const updated = { ...s, status:indexing ? state.pending : text ? state.ready : state.pending,
    characters:text ? bytes.toString('utf8').length : undefined, updatedAt:now }
  // Register file and publish the library entry together.
  const batch = await db.data.items.batch([
    {operationType:'Create',resourceBody:JSON.parse(JSON.stringify(doc))},
    {operationType:'Replace',id:s.id,ifMatch:s._etag,resourceBody:JSON.parse(JSON.stringify(updated))},
  ],org)
  if (!batch.code || batch.code >= 300 || batch.result?.some(op => op.statusCode >= 300)) {
    await db.sourceFiles.remove(key)
    return json({error:'upload-conflict'},409)
  }
  return indexing ? dispatch(db,(await lookup(db,s,s.id))!) : updated
}

async function readText(db: Database, s: Source, limit = 2000000) {
  if (s.videoVersion && s.markdown === undefined) {
    if (s.videoReady !== 1) return
    return (await db.sourceFiles?.read(s.organizationId+'/sources/'+s.id+'/source.md',limit))?.toString('utf8')
  }
  if (!s.filename) return s.markdown?.slice(0,limit)
  const bytes = await db.sourceFiles?.read(blob(s) + (isText(s) ? '' : '.txt'),limit)
  return bytes?.toString('utf8')
}

export function sources(db: Database, organizationId: string, createdBy: string, solutionId?: string) {
  const actor = { organizationId,createdBy,solutionId }
  return async (req: Request,id?: string,action?: string) => {
    const { method } = req
    const params = new URL(req.url).searchParams
    if (!id && method === 'GET') {
      if(params.has('videoUrl')){
        const link=videoLink(params.get('videoUrl'))
        if(!link)return invalid()
        const saved=await savedVideo(db,actor,link.url)
        return json({reusable:saved?1:0,sources:saved?[{...describe(saved),status:state.ready}]:[]})
      }
      const page = parsePage(params,50)
      const q = params.get('q')?.trim()
      if (typeof page === 'string' || (q?.length ?? 0) > 300) return invalid()
      const { where,args } = scope(actor)
      if (q) {
        where.push('(CONTAINS(c.title,@q,true) OR CONTAINS(c.filename,@q,true) OR CONTAINS(c.description,@q,true) OR EXISTS(SELECT VALUE t FROM t IN c.tags WHERE CONTAINS(t,@q,true)))')
        args.push({name:'@q',value:q})
      }
      const { rows,next } = await pageByChange<Source>(db,organizationId,page,where,args,fields)
      await statuses(db,organizationId,rows)
      return json({sources:rows.map(describe),next})
    }
    if (!id) {
      if (method !== 'POST') return allowed('GET, POST')
      const s = await create(db,actor,await req.json().catch(() => null))
      return s instanceof Response ? s : json({source:describe(s)},201)
    }
    const s = await lookup(db,actor,id)
    if (!s || method !== 'GET' && s.createdBy !== createdBy) return missing()
    if (action === 'dna') {
      if (method !== 'GET') return allowed('GET')
      if (!s.videoVersion || !s.jobId || s.videoReady !== 1) return missing()
      const file = await db.sourceFiles?.read(organizationId+'/sources/'+id+'/video-dna.json',2*1024*1024)
      if (!file) return missing()
      const dna = JSON.parse(file.toString('utf8'))
      return dna?.taskId === s.jobId ? json({dna}) : missing()
    }
    if (action === 'retry-transcript') {
      if (method !== 'POST') return allowed('POST')
      if (!s.videoVersion) return invalid()
      await statuses(db,organizationId,[s])
      if (s.status !== state.failed) return invalid()
      if (s.videoReady === 1) {
        if (!db.sourceFiles?.indexing) return unavailable()
        return json({source:describe(await dispatch(db,s))},202)
      }
      return queueVideo(db,s,s)
    }
    if (action === 'file') {
      if (!s.filename || !db.sourceFiles) return missing()
      if (method === 'PUT') {
        const bytes = await readUpload(req,s.sizeBytes!)
        if (!bytes) return badBody()
        const updated = await finish(db,s,bytes)
        return updated instanceof Response ? updated : json({source:describe(updated)},202)
      }
      if (method !== 'GET') return allowed('GET, PUT')
      if (s.status === state.uploading) return missing()
      const bytes = await db.sourceFiles.read(blob(s))
      return bytes ? new Response(new Uint8Array(bytes),{headers:{...headers,'X-Content-Type-Options':'nosniff',
        'Content-Security-Policy':"sandbox", 'Content-Type':s.entityType === 'PDF' ? 'application/pdf' :
          isText(s) ? 'text/plain; charset=utf-8' : 'application/octet-stream'}}) : missing()
    }
    if (action === 'process') {
      if (method !== 'POST') return allowed('POST')
      await statuses(db,organizationId,[s])
      if (s.videoVersion && s.videoReady !== 1) return invalid()
      if (!s.documentId || !db.sourceFiles?.indexing || !(s.status === state.pending || s.status === state.failed || s.status === state.ready)) return invalid()
      return json({source:describe(await dispatch(db,s))},202)
    }
    if (method === 'GET') {
      await statuses(db,organizationId,[s])
      const markdown = s.status === state.uploading ? undefined : await readText(db,s)
      return json({source:describe(s),markdown,part:0,parts:markdown ? 1 : 0})
    }
    if (method !== 'PATCH') return allowed('GET, PATCH')
    const input = await req.json().catch(() => null)
    if (!objectWith(input,['title','description','tags','markdown'])) return badBody()
    const { title = s.title, description = s.description ?? '', tags = s.tags, markdown } = input
    if (tags !== undefined && !validTags(tags) || !validTitle(title) || typeof description !== 'string' || description.length > 4000 ||
        markdown !== undefined && (s.filename || s.videoVersion && s.videoReady !== 1 || typeof markdown !== 'string')) return badBody()
    const next = { ...s,title:title.trim(),description,tags,updatedAt:new Date().toISOString(),
      ...(typeof markdown === 'string' ? {markdown,characters:markdown.length,status:markdown ? state.ready : state.empty} : {}) }
    if (large(next)) return json({error:'too-large'},413)
    await db.data.item(id,organizationId).replace(next,condition(s))
    return json({source:describe(next)})
  }
}

async function linked(db: Database, work: Scope & {sourceIds?:string[]}, ids = work.sourceIds ?? []) {
  if (!ids.length) return []
  const { where,args } = scope(work)
  const { resources } = await db.data.items.query<Source>({
    query: `SELECT ${fields},c.organizationId FROM c WHERE ${where.join(' AND ')} AND ARRAY_CONTAINS(@ids,c.id)`,
    parameters:[...args,{name:'@ids',value:ids}],
  },{ partitionKey:work.organizationId }).fetchAll()
  const rows = new Map(resources.map(s => [s.id,s]))
  return ids.flatMap(id => rows.get(id) ?? [])
}

// Use the same source scope and excerpt ranking as the work editor, in the caller's partition.
export async function chatSources(db:Database,actor:Scope,options:{openId?:string;link:string},query:string) {
  const {where,args}=scope(actor)
  const {resources}=await db.data.items.query<string>({
    query:`SELECT TOP 24 VALUE c.id FROM c WHERE ${where.join(' AND ')} ORDER BY c.updatedAt DESC`,parameters:args,
  },{partitionKey:actor.organizationId}).fetchAll()
  const ids=[...new Set([...(options.openId?[options.openId]:[]),...resources])].slice(0,24)
  const hits=await passages(db,actor,ids,query,5)
  return json({text:JSON.stringify(hits.map(({documentId,title,text})=>({title,text,link:options.link+'/'+documentId})))})
}

// Bounded lexical excerpts. Only read blobs already linked to this work.
async function search(db: Database, work: Work, req: Request) {
  const input = await req.json().catch(() => null)
  if (!objectWith(input,['query','limit']) || typeof input.query !== 'string' || input.query.length > 4000) return badBody()
  const limit = input.limit ?? 6
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 20) return badBody()
  return json({hits:await passages(db,work,work.sourceIds??[],input.query,limit)})
}

async function passages(db:Database,work:Scope,ids:string[],query:string,limit:number) {
  const words = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]+/gu))].slice(0,16)
  const score = (t: string) => {
    const text = t.toLowerCase()
    return words.filter(w => text.includes(w)).length
  }
  const rows = (await linked(db,work,ids)).sort((a,b) => score(b.title)-score(a.title)).slice(0,24)
  const hits = []
  for (let i=0;i<rows.length;i+=4) {
    hits.push(...await Promise.all(rows.slice(i,i+4).map(async row => {
      const s = row.filename ? row : await lookup(db,work,row.id)
      const text = s && await readText(db,s,128000)
      if (!text) return
      let best = -1, start = 0
      for (let n=0;n<text.length;n+=1200) {
        const rank = score(text.slice(n,n+1400))
        if (rank > best) { best = rank; start = n }
      }
      return { documentId:row.id,title:row.title,source:document(row).source,chunkIndex:start/1200,
        text:text.slice(start,start+1400),score:best+score(row.title) }
    })))
  }
  return hits.filter(h => h !== undefined).sort((a,b) => b.score-a.score).slice(0,limit)
}

export async function workDocuments(db: Database, work: Work, req: Request, target?: string) {
  const ids = work.sourceIds ?? []
  const { organizationId:org, createdBy, solutionId } = work
  if (target === 'search') return req.method === 'POST' ? search(db,work,req) : allowed('POST')
  if (target && (!uuidPattern.test(target) || !ids.includes(target))) return missing()
  if (req.method === 'GET') {
    if (target) {
      const s = await lookup(db,work,target)
      if (!s || s.status === state.uploading) return missing()
      const markdown = await readText(db,s)
      return markdown === undefined ? json({error:'not-ready',message:'The text is not ready yet.'},409)
        : json({document:document(s),markdown})
    }
    const rows = await linked(db,work)
    await statuses(db,org,rows)
    return json({documents:rows.map(document)})
  }
  if (work.visibility === 1) return json({error:'published'},409)
  if (target ? req.method !== 'DELETE' : req.method !== 'POST') return allowed(target ? 'GET, DELETE' : 'GET, POST')
  const save = async (sourceIds: string[]) => {
    const next = { ...work, sourceIds }
    if (large(next)) return json({error:'too-large'},413)
    await db.data.item(work.id,org).replace(next,condition(work))
  }
  if (target) return await save(ids.filter(id => id !== target)) ?? json({removed:true})
  const actor = { organizationId:org,createdBy,solutionId }
  let rows: Source[]
  if (req.headers.get('content-type')?.startsWith('multipart/form-data')) {
    if (Number(req.headers.get('content-length')) > maxBytes+65536) return badBody()
    const file = (await req.formData().catch(() => null))?.get('file')
    if (!(file instanceof File)) return badBody()
    const s = await create(db,actor,{kind:'file',name:file.name,sizeBytes:file.size,authorized:true})
    if (s instanceof Response) return s
    const uploaded = await finish(db,s,Buffer.from(await file.arrayBuffer()))
    if (uploaded instanceof Response) return uploaded
    rows = [uploaded]
  } else {
    const input = await req.json().catch(() => null)
    if (objectWith(input,['sourceIds'])) {
      if (!Array.isArray(input.sourceIds) || !input.sourceIds.length || input.sourceIds.length > 50 ||
          input.sourceIds.some(id => typeof id !== 'string' || !uuidPattern.test(id))) return badBody()
      const requested = [...new Set<string>(input.sourceIds)]
      rows = await linked(db,work,requested)
      if (rows.length !== requested.length) return missing()
    } else {
      if (!objectWith(input,['title','markdown','source']) ||
          !objectWith(input.source,['type','url','method']) || !['text','youtube','podcast'].includes(String(input.source.type))) return badBody()
      const s = await create(db,actor,{kind:input.source.type === 'text' ? 'content' : input.source.type,
        title:input.title,markdown:input.markdown,url:input.source.url,authorized:true})
      if (s instanceof Response) return s
      rows = [s]
    }
  }
  const added = rows.map(s => s.id).filter(id => !ids.includes(id))
  if (added.length) {
    const failure = await save([...added,...ids])
    if (failure) return failure
  }
  return json({documents:rows.map(document),document:document(rows[0]),existed:!added.length},added.length ? 201 : 200)
}
