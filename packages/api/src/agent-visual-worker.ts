import { CosmosClient, type Container } from '@azure/cosmos'
import { active, isUser, uuidPattern, type RecordHeader } from './credentials.js'
import { condition } from './responses.js'
import { credits, HELD, SETTLED, SUCCEEDED } from './credits.js'
import { sourceStorage } from './source-storage.js'
import { visualModel, maximumUsd, maxImage, visualPath, type Visual } from './agent-visual.js'

type Files = NonNullable<ReturnType<typeof sourceStorage>>
const signature = Buffer.from('89504e470d0a1a0a','hex')

export async function generateVisual(token:string, prompt:string, photo:Buffer|undefined, signal:AbortSignal, send=fetch,
  entityType:Visual['entityType']=photo?'Sheet':'Portrait', style?:Buffer) {
  const sheet=entityType==='Sheet'
  const inputs=[photo,style].flatMap(image=>image?[{type:'image_url',image_url:{url:'data:image/jpeg;base64,'+image.toString('base64')}}]:[])
  const response = await send('https://openrouter.ai/api/v1/images',{
    method:'POST', redirect:'error', signal:AbortSignal.any([signal,AbortSignal.timeout(300000)]),
    headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    body:JSON.stringify({model:visualModel,prompt,quality:'high',output_format:'png',
      aspect_ratio:sheet?'3:2':'1:1',size:sheet?'1536x1024':'2048x2048',
      ...(inputs.length?{input_references:inputs}:{})})
  })
  if (!response.ok || !response.body) throw Error('Generation failed')
  const reader=response.body.getReader(), chunks:Uint8Array[]=[]
  let size=0
  for (;;) {
    const part=await reader.read()
    if (part.done) break
    size+=part.value.length
    if (size>maxImage*1.5) { await reader.cancel(); throw Error('Oversize image') }
    chunks.push(part.value)
  }
  const result=JSON.parse(Buffer.concat(chunks).toString())
  const bytes=Buffer.from(result.data?.[0]?.b64_json ?? '', 'base64')
  const cost=result.usage?.cost
  if (!Number.isFinite(cost) || cost<0 || !bytes.subarray(0,8).equals(signature) ||
      bytes.length<33 || bytes.length>maxImage) throw Error('Invalid image result')
  return {bytes,cost:Math.min(cost,maximumUsd)}
}

// Only a job GUID travels on the queue. A retry after the claim must never call the provider twice.
export async function runVisual(data:Container,files:Files,org:string,member:string,id:string,signal:AbortSignal,
    generate:(prompt:string,photo:Buffer|undefined,signal:AbortSignal,entityType:Visual['entityType'],style?:Buffer)=>Promise<{bytes:Buffer;cost:number}>) {
  if (![org,member,id].every(k=>uuidPattern.test(k))) return false
  const item=data.item(id,org)
  const initial=(await item.read<Visual>()).resource
  if (!initial || initial.id!==id || initial.organizationId!==org || initial.partitionKey!==org ||
      initial.createdBy!==member || initial.ownedBy!==member || initial.entityName!=='AgentVisual' ||
      !['Sheet','Portrait','Illustration'].includes(initial.entityType) || initial.model!==visualModel ||
      !uuidPattern.test(initial.agentId) || !uuidPattern.test(initial.actionId)) return false
  let job=initial
  const path=visualPath(org,job.agentId,id)
  const save=async(patch:Partial<Visual>)=>{
    const {resource}=await item.replace<Visual>({...job,...patch,updatedAt:new Date().toISOString()},condition(job))
    if (!resource) throw Error('Missing job')
    job=resource
  }
  const cleanup=async()=>{
    if (job.entityType!=='Portrait') await files.remove(path+'.jpeg')
    if (job.hasStyle) await files.remove(path+'.style.jpeg')
  }
  if ([1,-1].includes(job.status)) { await cleanup(); return job.status===1 }
  const pay=credits(data,org,member,job.solutionId), invoice=await pay.read(job.actionId)
  if (!invoice || invoice.actorUserId!==member || invoice.ownerId!==id || invoice.ownerEntityName!=='AgentVisual') return false
  if (job.status===2) {
    if (Date.now()-Date.parse(job.updatedAt)<330000) throw Error('Generation is in progress')
    await save({status:3,prompt:undefined})
  }
  if (job.status===0) {
    if (invoice.status!==HELD) return false
    const [user,tenant]=await Promise.all([member,org].map(k=>data.item(k,org).read<RecordHeader>().then(r=>r.resource)))
    const agent=(await data.item(job.agentId,org).read()).resource
    const needsPhoto=job.entityType!=='Portrait'
    const authorized=active(user,org,member) && isUser(user) && active(tenant,org,org) && tenant.entityName==='Organization' &&
      agent?.entityName==='Member' && agent.entityType==='Agent' && agent.agentVersion===1 && !('garbageBinAt' in agent) &&
      agent.ownedBy===member && agent.organizationId===org && agent.solutionId===job.solutionId && agent.visualJobId===id &&
      (!needsPhoto || !!job.avatar && agent.avatar===job.avatar) && Date.now()-Date.parse(job.createdAt)<1800000
    await save({status:2})
    let cost:number|undefined
    try {
      if (!authorized || !job.prompt) throw Error('Invalid request')
      const photo=needsPhoto?await files.read(path+'.jpeg',2097153):undefined
      if (needsPhoto && (!photo || photo.length>2097152 || photo.readUInt16BE(0)!==0xffd8)) throw Error('Invalid photo')
      const style=job.hasStyle?await files.read(path+'.style.jpeg',1048577):undefined
      if (job.hasStyle && (!style || style.length>1048576 || style.readUInt16BE(0)!==0xffd8)) throw Error('Invalid style')
      const result=await generate(job.prompt,photo,signal,job.entityType,style)
      await files.put(path+'.png',result.bytes)
      cost=result.cost
    } catch { /* Never store a provider response, prompt or credential in status details. */ }
    await save({status:3,prompt:undefined,cost})
  }
  if (job.status!==3) return false
  if (invoice.status!==SETTLED) {
    if (job.cost) {
      if (invoice.status!==HELD) return false
      const charge=await pay.settle(job.actionId,[{service:4,model:visualModel,gateway:2,images:1,usd:job.cost}],SUCCEEDED)
      if ('status' in charge) throw Error('Settlement pending')
    } else await pay.release(job.actionId)
  }
  await save({status:job.cost===undefined?-1:1})
  await cleanup()
  return job.cost!==undefined
}

export function visualRunner(env:Record<string,string|undefined>) {
  const {DATABASE_URI:endpoint,DATABASE_KEY:key,DATABASE_ID:db,DATABASE_CONTAINER_ID_FOR_DATA:container,LLM_OPENROUTER_KEY:token}=env
  const files=sourceStorage(env)
  if (!endpoint || !key || !db || !container || !token || !files ||
      !/^https:\/\/[a-z0-9-]+-(dev|prod)\.documents\.azure\.com(?::443)?\/?$/.test(endpoint) ||
      !endpoint.includes(env.WRIGHTERY_PROFILE==='production'?'-prod.':'-dev.')) throw Error('Invalid visual worker configuration')
  const data=new CosmosClient({endpoint,key}).database(db).container(container)
  return (org:string,member:string,id:string,signal:AbortSignal)=>runVisual(data,files,org,member,id,signal,
    (prompt,photo,signal,type,style)=>generateVisual(token,prompt,photo,signal,fetch,type,style))
}
