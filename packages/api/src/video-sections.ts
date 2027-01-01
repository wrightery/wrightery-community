import type { Container } from '@azure/cosmos'
import { objectWith } from './responses.js'
import { uuidPattern } from './credentials.js'
import type { Cut, VideoJob } from './videos.js'

// Saved parts reference a completed revision's original section, never its assembled movie.
// Flattening keeps subsequent edits non-destructive and prevents nested renders or cycles.
export type Part = { renderId:string; label:string; start:number; end:number; length:number; sound?:1|-1; fade?:1|-1 }
export const maxParts=30, maxLength=600
export const secondsOf=(parts:Part[]=[])=>parts.reduce((n,p)=>n+p.end-p.start,0)
export const shotSeconds=(cut:Cut)=>cut.shots.reduce((n,s)=>n+s.seconds,0)
export const totalSeconds=(cut:Cut)=>secondsOf(cut.parts)+shotSeconds(cut)
export const clock=(n:number)=>Math.floor(Math.round(n)/60)+':'+String(Math.round(n)%60).padStart(2,'0')
export const renderedLength=(job:VideoJob)=>job.measured?
  Math.round(job.measured.reduce((a,b)=>a+b,0)*30)/30:shotSeconds(job.cut)

export function sections(job:VideoJob){
  const {cut}=job, length=renderedLength(job)
  const parts=[...(cut.parts??[])]
  if(length)parts.push({renderId:job.id,label:(cut.chapter?.trim() || cut.title).slice(0,100),start:0,end:length,length})
  return parts
}

export function validParts(parts:unknown,shots:number):parts is Part[]{
  if(!Array.isArray(parts)||parts.length+(shots?1:0)>maxParts)return false
  for(const p of parts){
    if(!objectWith(p,['renderId','label','start','end','length','sound','fade'])||
      typeof p.renderId!=='string'||!uuidPattern.test(p.renderId)||typeof p.label!=='string'||!p.label.trim()||p.label.length>100||
      ![p.start,p.end,p.length].every(n=>typeof n==='number'&&Number.isFinite(n)&&Math.abs(n*30-Math.round(n*30))<.00001)||Number(p.start)<0||Number(p.end)<=Number(p.start)||
      Number(p.end)>Number(p.length)||Number(p.length)>180||
      (p.sound!==undefined&&p.sound!==1&&p.sound!==-1)||(p.fade!==undefined&&p.fade!==1&&p.fade!==-1))return false
  }
  return secondsOf(parts)+shots<=maxLength
}

// Resolve storage keys only from the caller's finished jobs. Check their source works again in the Worker.
export async function openParts(data:Container,org:string,member:string,solution:string|undefined,parts:Part[]){
  const belongs=(r:{organizationId?:string;partitionKey?:string;solutionId?:string;createdBy?:string;ownedBy?:string}|undefined)=>r && r.organizationId===org && r.partitionKey===org && r.solutionId===solution &&
    r.createdBy===member && r.ownedBy===member && !('garbageBinAt' in r)
  const ids=[...new Set(parts.map(p=>p.renderId))]
  const jobs=new Map<string,VideoJob>()
  await Promise.all(ids.map(async id=>{
    const {resource:job}=await data.item(id,org).read<VideoJob>()
    if(!job||job.id!==id||!belongs(job)||job.entityName!=='VideoRender'||job.status!==1||
       !uuidPattern.test(job.workId)||!job.cut?.shots?.length)return
    const {resource:work}=await data.item(job.workId,org).read()
    if(!belongs(work)||work.id!==job.workId||work.entityName!=='Context'||work.entityType!=='Video'||work.draftVersion!==1)return
    jobs.set(id,job)
  }))
  if(!parts.every(p=>jobs.has(p.renderId)&&p.length===renderedLength(jobs.get(p.renderId)!)))return
  return parts.map(p=>{
    const job=jobs.get(p.renderId)!
    let start=0
    const notes=job.cut.shots.flatMap((s,i)=>{
      const from=Math.max(start,p.start)
      start+=job.measured?.[i]??s.seconds
      const until=Math.min(start,p.end)
      if(from>=until)return []
      return [[from+'–'+until,s.visual.slice(0,64),p.sound!==-1?s.voice.slice(0,50):'',s.caption.slice(0,32)].filter(Boolean).join(' ')]
    })
    return { ...p, notes, path:org+'/videos/'+job.workId+'/'+job.id+(job.cut.parts?.length?'-section':'')+'.mp4' }
  })
}

// Only include the description and spoken words of the part of a shot that overlaps the trim.
// These are planning notes, never evidence that a generated picture or spoken line actually matched.
export async function partNotes(data:Container,org:string,member:string,solution:string|undefined,parts:Part[]){
  const sources=await openParts(data,org,member,solution,parts)
  if(!sources)return
  return sources.map(p=>p.notes)
}

export function timeline(cut:Cut){
  let at=0
  const span=(duration:number)=>{const start=at;at+=duration;return clock(start)+'–'+clock(at)}
  const parts=cut.parts?.map(({renderId,length,...p},i)=>({...p,part:i+1,time:span(p.end-p.start)}))
  const shots=cut.shots.map((s,i)=>({...s,shot:i+1,time:span(s.seconds)}))
  return {...cut,parts,shots}
}

// The model refers to part numbers from this revision. It cannot supply storage or record IDs.
export function proposedParts(value:unknown,cut:Cut):Part[]|undefined {
  if(!Array.isArray(value)||value.length>maxParts)return
  const result:Part[]=[]
  for(const edit of value){
    if(!objectWith(edit,['part','start','end','sound','fade'])||!Number.isInteger(edit.part))return
    const original=cut.parts?.[Number(edit.part)-1]
    if(!original)return
    const {part,...patch}=edit
    const next={...original,...patch}
    if(!validParts([next],0)||next.start<original.start||next.end>original.end)return
    result.push(next)
  }
  return result
}

export const editingGuide=(shortForm:boolean)=>[
  'Each part has planning notes with seconds measured from the original section start. These are descriptions, not playback evidence. Match the creator’s time to the full timeline, then translate it into the source range using the part start.',
  'Assume no editing experience. Use the creator’s language for chat explanations only. Follow the output language rules for the film. Interpret ordinary descriptions and timestamps against the supplied timeline. Explain adjustments in everyday words and give one example of what to ask next. If the moment is ambiguous ask ONE short question with two concrete possibilities instead of guessing.',
  shortForm?'Use one proposal for the short. When appending, return only new shots. Otherwise include the whole editable sequence.':'For a long story plan the arc, then draft only the next section (up to 60 seconds), preserving earlier parts. Keep identities and screen direction stable. Pick up from the last action. End intermediate sections with a bridge, reserving the payoff for the final section. Suggest a short chapter title in "chapter".',
  'For edits to finished parts, return JSON with "summary" and "parts" in desired order. Use only {"part":1,"start":0,"end":5,"sound":1,"fade":-1}. Part numbers are one-based. Omit unchanged fields. Times are integer seconds inside that source, end exclusive. Keep ranges inside the saved trim. Repeat a part with nonoverlapping ranges to remove a middle interval. sound -1 mutes and 1 restores. fade 1 fades in and out and -1 cuts directly. Preserve unmentioned parts. Never rewrite a finished part as generated shots.',
  'Omitting parts preserves all finished parts. Omitting shots preserves the current editable section. Describe what changes, what stays and whether new footage is needed. Reordering or trimming finished parts needs no new generation. Do not claim you saw footage or heard audio from timeline data alone. If the request requires new footage, propose that separately.'
].join(' ')
