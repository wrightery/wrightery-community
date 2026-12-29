import { capped } from './capped.js'
import { randomUUID } from 'node:crypto'
import { ownAvatarPath } from './public-storage.js'
import { credits, creditsFor, ACTION_OTHER } from './credits.js'
import { uuidPattern } from './credentials.js'
import { allowed, badBody, condition, json, missing, objectWith } from './responses.js'
import type { Database } from './store.js'

export const visualModel = 'openai/gpt-image-2.5-flare'
export const maximumUsd = 0.50
export const maxImage = 12 * 1024 * 1024
const limit = creditsFor(maximumUsd)
type Agent = Record<string, unknown> & { id: string; _etag: string }
export type Visual = {
  id:string; entityName:'AgentVisual'; entityType:'Portrait'|'Sheet'|'Illustration'; hasStyle?:boolean; agentId:string; avatar?:string
  organizationId:string; partitionKey:string; solutionId?:string; ownedBy:string; createdBy:string
  actionId:string; model:string; prompt?:string; cost?:number; status:number; createdAt:string; updatedAt:string; _etag:string
}
export const visualPath = (org:string, agent:string, id:string) => org+'/agent-visuals/'+agent+'/'+id

async function load(db:Database, agent:Agent, id:unknown) {
  if (typeof id !== 'string' || !uuidPattern.test(id)) return
  const org = agent.organizationId as string
  const job = (await db.data.item(id,org).read<Visual>()).resource
  if (job && job.id===id && job.entityName==='AgentVisual' && job.organizationId===org && job.partitionKey===org &&
      job.agentId===agent.id && job.ownedBy===agent.ownedBy && job.solutionId===agent.solutionId) return job
}

export async function validVisual(db:Database, agent:Agent, id:unknown, type:'Sheet'|'Illustration') {
  const job = await load(db,agent,id)
  return job?.status===1 && job.entityType===type && !!agent.avatar && job.avatar===agent.avatar
}

export async function agentVisual(db:Database, org:string, owner:string, solutionId:string|undefined, agent:Agent, req:Request) {
  const files = db.sourceFiles
  const params = new URL(req.url).searchParams
  if (req.method==='GET' && params.has('image')) {
    const image = await load(db,agent,params.get('image'))
    if (!files || image?.status!==1 || image.entityType!=='Portrait' && image.avatar!==agent.avatar) return missing()
    const bytes = await files.read(visualPath(org,agent.id,image.id)+'.png',maxImage+1)
    if (!bytes || bytes.length>maxImage) return missing()
    return new Response(new Uint8Array(bytes), { headers: {
      'content-type':'image/png', 'cache-control':'private, no-store', 'x-content-type-options':'nosniff'
    } })
  }
  if (!files?.visual) return json({error:'visuals-unavailable'},503)
  const last = await load(db,agent,agent.visualJobId)
  if (req.method==='GET') {
    const job = params.has('job') ? await load(db,agent,params.get('job')) : last
    if (!job && params.has('job')) return missing()
    if (job && job.entityType!=='Portrait' && job.avatar!==agent.avatar) {
      if (params.has('job')) return missing()
      return json({model:visualModel,limit})
    }
    const expired=job && (job.status===0 || job.status===2) &&
      Date.now()-Date.parse(job.updatedAt)>=(job.status===0 ? 30*60_000 : 10*60_000)
    return json({model:visualModel,limit,job:job && {id:job.id,entityType:job.entityType,status:expired?-1:job.status}})
  }
  if (req.method!=='POST') return allowed('GET, POST')
  const raw=await capped(req,1_500_000)
  if (!raw) return json({error:'too-large'},413)
  let body:unknown
  try { body=JSON.parse(new TextDecoder().decode(raw)) } catch { return badBody() }
  if (params.size || !objectWith(body,['model','limit','entityType','prompt','avatar','styleJpeg']) ||
    body.model!==visualModel || body.limit!==limit || typeof body.prompt!=='string' || !body.prompt.trim() ||
    body.prompt.length>6000 || body.entityType!=='Sheet' && body.entityType!=='Portrait' && body.entityType!=='Illustration') return badBody()
  // Never fetch a caller-supplied address. The optional layout/style input is a metadata-free JPEG from the form.
  let style:Buffer|undefined
  if (body.styleJpeg!==undefined) {
    if (typeof body.styleJpeg!=='string' || !body.styleJpeg.startsWith('/9j/')) return badBody()
    style=Buffer.from(body.styleJpeg,'base64')
    if (style.length<4 || style.length>1048576 || style.toString('base64')!==body.styleJpeg ||
      style.readUInt16BE(style.length-2)!==0xffd9) return badBody()
  }
  if (last && [0,2,3].includes(last.status)) {
    // Never start a second paid request while the first can still run. Expire abandoned claims by ETag.
    const timeout=last.status===0 ? 30*60_000 : 10*60_000
    if (last.status===3 || Date.now()-Date.parse(last.updatedAt)<timeout) return json({error:'visual-busy'},409)
    try {
      await db.data.item(last.id,org).replace({...last,prompt:undefined,status:-1},condition(last))
    } catch { return json({error:'changed'},409) }
    await credits(db.data,org,owner,solutionId).release(last.actionId)
    const stem=visualPath(org,agent.id,last.id)
    if (last.entityType!=='Portrait') await files.remove(stem+'.jpeg')
    if (last.hasStyle) await files.remove(stem+'.style.jpeg')
  }
  const needsPhoto = body.entityType!=='Portrait'
  let reference:Buffer|undefined
  if (needsPhoto) {
    const key = typeof agent.avatar === 'string' && ownAvatarPath(agent.avatar,org,agent.id)
    if (!db.publicFiles || !key || agent.avatar!==body.avatar) return json({error:'save-photo'},409)
    reference = await db.publicFiles.readPortrait(key)
    if (!reference || reference.length<2 || reference.length>2097152 || reference.readUInt16BE(0)!==0xffd8)
      return json({error:'invalid-photo'},422)
  } else if (body.avatar!==undefined) return badBody()
  const id=randomUUID(), actionId=randomUUID(), now=new Date().toISOString()
  const pay=credits(db.data,org,owner,solutionId)
  const hold=await pay.hold(actionId,ACTION_OTHER,limit,limit,{entityName:'AgentVisual',id})
  if ('status' in hold) return json(hold,hold.status)
  const job={id,actionId,entityName:'AgentVisual',entityType:body.entityType,agentId:agent.id,
    organizationId:org,partitionKey:org,solutionId,ownedBy:owner,createdBy:owner,updatedBy:owner,createdAt:now,
    updatedAt:now,prompt:body.prompt.trim(),model:visualModel,status:0,...(needsPhoto?{avatar:agent.avatar}:{}),...(style?{hasStyle:true}:{})}
  const stem=visualPath(org,agent.id,id)
  const cleanup=async()=>{
    if (reference) await files.remove(stem+'.jpeg')
    if (style) await files.remove(stem+'.style.jpeg')
  }
  try {
    if (reference) await files.put(stem+'.jpeg',reference)
    if (style) await files.put(stem+'.style.jpeg',style)
    const batch=await db.data.items.batch([
      {operationType:'Create',resourceBody:JSON.parse(JSON.stringify(job))},
      {operationType:'Replace',id:agent.id,ifMatch:agent._etag,resourceBody:JSON.parse(JSON.stringify({...agent,visualJobId:id}))}
    ],org)
    if (batch.result?.length!==2 || !batch.result.every(r=>r.statusCode>=200 && r.statusCode<300)) {
      await pay.release(actionId)
      await cleanup()
      return json({error:'changed'},409)
    }
    await files.visual(id,org,owner)
  } catch {
    const pending=await load(db,agent,id)
    if (pending && pending.status!==0) return json({id},202)
    if (pending) await db.data.item(id,org).replace({...pending,prompt:undefined,status:-1},condition(pending))
    await pay.release(actionId)
    await cleanup()
    return json({error:'queue-unavailable'},503)
  }
  return json({id},202)
}
