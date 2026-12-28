import {mkdtemp,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {CosmosClient,type Container} from '@azure/cosmos'
import {active,isUser,uuidPattern,type RecordHeader} from './credentials.js'
import {condition} from './responses.js'
import {sourceStorage} from './source-storage.js'
import {analyzeRecording,exportRecording} from './recording-media.js'
import {location,type Recording} from './recordings.js'
import {maxBytes,validEdit,type Edit} from './recording-plan.js'
import type {Work} from './videos.js'

type Files=NonNullable<ReturnType<typeof sourceStorage>>
export async function runRecording(data:Container,files:Files,org:string,member:string,id:string,signal:AbortSignal,
  analyze=analyzeRecording,encode=exportRecording){
  if(!files.recordings||![org,member,id].every(v=>uuidPattern.test(v)))return false
  const item=data.item(id,org)
  const {resource:r}=await item.read<Recording>()
  if(!r||r.entityName!=='VideoRecording'||r.id!==id||r.createdBy!==member||r.ownedBy!==member||r.organizationId!==org||
    r.partitionKey!==org||!uuidPattern.test(r.workId)||!r.workId.startsWith('706b0006-')||'garbageBinAt'in r)return false
  if(r.status!==0)return r.status===1
  const [u,t,w]=await Promise.all([data.item(member,org).read<RecordHeader>(),data.item(org,org).read<RecordHeader>(),data.item(r.workId,org).read<Work>()])
  const work=w.resource
  let job=r
  const save=async(patch:Partial<Recording>)=>{
    const {resource}=await item.replace<Recording>({...job,...patch,modifiedBy:member,updatedAt:new Date().toISOString()},condition(job))
    if(!resource)throw Error('Recording write failed')
    job=resource
  }
  if(!active(u.resource,org,member)||!isUser(u.resource)||!active(t.resource,org,org)||t.resource.entityName!=='Organization'||
    !work||work.entityName!=='Context'||work.entityType!=='Video'||work.draftVersion!==1||work.recordingId!==r.id||
    work.createdBy!==member||work.ownedBy!==member||work.organizationId!==org||work.partitionKey!==org||work.solutionId!==r.solutionId||
    'garbageBinAt'in work||Date.now()-Date.parse(r.updatedAt)>40*60000){
    await save({status:-1,error:'Recording authorization expired.'})
    return false
  }
  await save({status:2})
  const dir=await mkdtemp(join(tmpdir(),'recording-')),path=location(r)
  try{
    if(!Number.isInteger(r.size)||r.size<1||r.size>maxBytes||await files.recordings.size(path+'original')!==r.size)throw Error('Invalid size')
    await files.recordings.download(path+'original',join(dir,'original'),r.size,signal)
    if(!r.cues){
      const {duration,cues}=await analyze(dir,signal)
      const edit:Edit={revision:1,removed:cues.flatMap((c,i)=>c.kind===1||c.kind===2?[i]:[]),captions:1,corrections:{}}
      if(!validEdit(edit as unknown,cues))edit.removed=[]
      if(!await files.recordings.size(path+'preview.mp4'))await files.putVideo(path+'preview.mp4',join(dir,'preview.mp4'),signal)
      await save({duration,cues,history:[edit],status:1})
    }else{
      const edit=r.history.at(-1)
      if(!edit||!validEdit(edit,r.cues))throw Error('Invalid edit')
      const out=path+edit.revision+'.mp4'
      const outputs=[...new Set([...(r.outputs??[]),edit.revision])]
      await save({outputs})
      if(!await files.recordings.size(out)){
        await encode(dir,r.cues,edit,signal,(done,count)=>save({done,count}))
        await files.putVideo(out,join(dir,'output.mp4'),signal)
      }
      await save({exported:edit.revision,status:1})
    }
    return true
  }catch{
    await save({status:-1,error:r.cues?'Export failed. Your saved edit is intact.':'Could not analyze this recording. Use a spoken MP4 or MOV up to 15 minutes, or retry.'})
    return false
  }finally{await rm(dir,{recursive:true,force:true})}
}

export function recordingRunner(env:Record<string,string|undefined>){
  const {DATABASE_URI:endpoint,DATABASE_KEY:key,DATABASE_ID:db,DATABASE_CONTAINER_ID_FOR_DATA:container}=env
  const files=sourceStorage(env)
  if(!endpoint||!key||!db||!container||!files?.recordings||
    !/^https:\/\/[a-z0-9-]+-(dev|prod)\.documents\.azure\.com(?::443)?\/?$/.test(endpoint)||
    !endpoint.includes(env.WRIGHTERY_PROFILE==='production'?'-prod.':'-dev.'))throw Error('Invalid recording worker configuration')
  const data=new CosmosClient({endpoint,key}).database(db).container(container)
  return (org:string,member:string,id:string,signal:AbortSignal)=>runRecording(data,files,org,member,id,signal)
}
