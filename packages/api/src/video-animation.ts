import {createHash,randomUUID} from 'node:crypto'
import type {Database} from './store.js'
import type {Cut,Work,Shot} from './videos.js'
import {condition,json,objectWith,badBody,missing} from './responses.js'

type Ticket={id:string;digest:string;started:string;revision:number;failed?:1}
export type AnimationWork={animationExport?:Ticket}
const base=(work:Work,id:string)=>work.organizationId+'/videos/'+work.id+'/animation/'+work.ownedBy+'/'+id
const waiting=(ticket:Ticket)=>json({jobId:ticket.id,state:'rendering',revision:ticket.revision},202)
const failed=(ticket:Ticket)=>json({jobId:ticket.id,state:'failed',revision:ticket.revision})

export async function animationStatus(db:Database,work:Work,id:unknown){
  const ticket=work.animationExport,files=db.sourceFiles
  if(!ticket||id!==ticket.id||!files)return missing()
  const path=base(work,ticket.id)+'.mp4'
  if(await files.read(path,1))return json({state:'ready',jobId:id,revision:ticket.revision,url:await files.readUrl(path,1800)})
  if(ticket.failed||Date.now()-Date.parse(ticket.started)>15*60_000)return failed(ticket)
  const {resource:task}=await db.data.item(ticket.id,work.organizationId).read()
  if(task?.entityName==='WorkerTask'&&task.type==='http.video.animation'&&task.input?.jobId===ticket.id&&
    ['rejected','failed','cancelled'].includes(task.status))return failed(ticket)
  return waiting(ticket)
}

// Reconstruct all picture references from the authenticated saved cut. No client
// URLs, provider settings, credit holds or replacements of an approved MP4.
export async function exportAnimation(db:Database,work:Work,cut:Cut,raw:unknown,frame:(shot:Shot)=>string|undefined){
  const files=db.sourceFiles,format=cut.direction?.format??0
  if(!files?.animation)return json({message:'Animation export is unavailable.'},503)
  if(!objectWith(raw,['revision','look','title','length','photo'])||!['city','prism','sparkling'].includes(String(raw.look))||
    typeof raw.look!=='string'||typeof raw.title!=='string'||raw.title.length>90||typeof raw.length!=='number'||
    !Number.isFinite(raw.length)||raw.length<1||raw.length>30||work.recordingId||cut.parts?.length||cut.shots.length>8||
    cut.shots.some(s=>s.seconds<1||s.caption.length>160||s.voice.trim()&&cut.direction?.sound!==4)||
    (cut.shots.length&&cut.shots.reduce((n,s)=>n+s.seconds,0)!==raw.length)||
    raw.look==='city'&&(format!==0||(cut.shots[0]?.seconds??raw.length)>8)||
    raw.photo!==undefined&&(cut.shots.length||typeof raw.photo!=='string'||raw.photo.length>110000||
      !/^data:image\/jpeg;base64,\/9j\/[a-zA-Z0-9+/]+=*$/.test(raw.photo)))return badBody()
  if(raw.revision!==cut.revision)return json({message:'The storyboard changed. Reopen the preview.'},409)
  const shots=cut.shots.map(s=>({seconds:s.seconds,caption:cut.direction?.onScreenText===1?'':s.caption,key:frame(s)}))
  if(shots.some(s=>!s.key))return json({message:'Finish the storyboard pictures before exporting.'},409)
  const data=Buffer.from(JSON.stringify({version:1,format,look:raw.look,title:cut.direction?.onScreenText===1?'':raw.title,length:raw.length,shots,photo:raw.photo}))
  const digest=createHash('sha256').update(data).digest('hex')
  const last=work.animationExport
  if(last){
    const status=await animationStatus(db,work,last.id)
    const result=await status.clone().json()
    if(result.state==='rendering'||result.state==='ready'&&last.digest===digest&&cut.revision===last.revision)
      return last.digest===digest&&cut.revision===last.revision?status:json({message:'Another export is still running.'},409)
  }
  if(files.guardDevRenders){
    const key='wrightery-worker-development'
    const lease=await db.data.item(key,key).read().then(r=>r.resource).catch(()=>undefined)
    if(lease?.entityName!=='WorkerDevLease'||!lease.session||!(Date.parse(lease.expiresAt)>Date.now()+30000)||
       lease.handlers?.['http.video.animation']!==1)return json({message:'The animation worker is not ready. Try again shortly.'},503)
  }
  const ticket:Ticket={id:randomUUID(),started:new Date().toISOString(),digest,revision:cut.revision}
  const item=db.data.item(work.id,work.organizationId)
  let updated
  try{updated=(await item.replace({...work,animationExport:ticket},condition(work))).resource}
  catch(e){if((e as {code:number}).code===412)return json({message:'The project changed. Reopen the preview.'},409);throw e}
  try{
    await files.put(base(work,ticket.id)+'.json',data)
    await files.animation(ticket.id,work.id,work.organizationId,work.ownedBy)
    return waiting(ticket)
  }catch{
    if(updated)await item.replace({...updated,animationExport:{...ticket,failed:1}},condition(updated)).catch(()=>{})
    return json({message:'Could not start this animation export.'},503)
  }
}
