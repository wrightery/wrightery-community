import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import type {Container} from '@azure/cosmos'
import {owns,uuidPattern} from './credentials.js'
import type {Cut,Shot} from './videos.js'
import {heygen,VoiceError} from './video-voice.js'

export type Speaker={id:string;name:string;handle?:string;kind:string;fileId:string;digest?:string;transcript?:string;avatar?:string;sheetId?:string;gender?:string}
type Profile={id:string;entityName:string;entityType?:string;name?:string;firstName?:string;lastName?:string;handle?:string;avatar?:string;sheetId?:string;gender?:string;organizationId:string;partitionKey:string
  solutionId?:string;ownedBy?:string;createdBy?:string;pending?:boolean;garbageBinAt?:string}
type Recording=Profile & {memberId:string;fileId:string;digest?:string;transcript?:string}
export type Binding={key:string;id:string;fileId:string;transcript?:string}
export const speakerKey=(s:Shot)=>s.speaker?.trim()||'Voice '+(s.presenter??1)
const normalize=(v:string)=>v.trim().toLowerCase().replace(/^@/,'').replace(/\s+/g,' ')
export const samplePath=(org:string,b:Pick<Binding,'id'|'fileId'>)=>org+'/member-audio/'+b.id+'/'+b.fileId

// The same member, owner, application and immutable blob checks as the private sample endpoint.
// A creative template or a speaker name alone never grants access to another person's recording.
export async function voiceDirectory(data:Container,org:string,owner:string,solution?:string){
  const query=async <T>(predicate:string,fields:string)=>(await data.items.query<T>({
    query:'SELECT c.id,c.entityName,c.entityType,c.ownedBy,c.createdBy,c.partitionKey,c.organizationId,c.solutionId,'+fields+
      ' FROM c WHERE c.organizationId = @org AND '+predicate+' AND NOT IS_DEFINED(c.garbageBinAt)',
    parameters:[{name:'@org',value:org},{name:'@me',value:owner}]
  },{partitionKey:org}).fetchAll()).resources
  const samples=await query<Recording>("c.entityName = 'MemberAudioSample' AND c.ownedBy = @me",'c.memberId,c.fileId,c.digest,c.transcript')
  if(!samples.length)return []
  const members=await query<Profile>(`(
    (c.id = @me AND (c.entityName = 'User' OR (c.entityName = 'Member' AND c.entityType = 'User'))) OR
    ((c.ownedBy = @me OR (NOT IS_DEFINED(c.ownedBy) AND c.createdBy = @me)) AND
    (c.entityName = 'Agent' OR c.entityName = 'Human' OR (c.entityName = 'Member' AND (c.entityType = 'Agent' OR c.entityType = 'Human'))))
  )`,'c.name,c.firstName,c.lastName,c.handle,c.avatar,c.sheetId,c.gender,c.pending')
  const profiles=new Map(members.map(p=>[p.id,p]))
  // Optional local index for previously transcribed recordings. Keyed by immutable file ID, never a display name.
  const index:Record<string,{digest?:string;transcript?:string}>=process.env.VIDEO_SAMPLE_INDEX?
    JSON.parse(await readFile(process.env.VIDEO_SAMPLE_INDEX,'utf8').catch(()=>'{}')):{}
  const result:Speaker[]=[]
  for(const sample of samples){
    const m=profiles.get(sample.memberId)
    if(!m)continue
    const kind=m.entityName==='Member'?m.entityType:m.entityName
    if(!kind||(kind==='User'?m.id!==owner:!owns(m,owner)||kind!=='Agent'&&kind!=='Human'))continue
    if(m.pending||m.partitionKey!==org||m.organizationId!==org||m.solutionId&&m.solutionId!==solution||
      sample.partitionKey!==org||sample.organizationId!==org||sample.solutionId!==solution||sample.ownedBy!==owner||
      sample.id!=='member-audio-'+m.id||!uuidPattern.test(m.id)||!uuidPattern.test(sample.fileId))continue
    const extra=index[sample.fileId]
    const name=m.name?.trim()||[m.firstName,m.lastName].filter(Boolean).join(' ').trim()||m.handle||(kind==='User'?'My voice':'')
    if(!name)continue
    result.push({id:m.id,name,handle:m.handle,kind,fileId:sample.fileId,...(typeof m.avatar==='string'&&m.avatar?{avatar:m.avatar}:{}),...(kind==='Agent'&&typeof m.sheetId==='string'&&m.sheetId?{sheetId:m.sheetId}:{}),...(typeof m.gender==='string'&&m.gender?{gender:m.gender}:{}),
      digest:sample.digest??extra?.digest,transcript:sample.transcript??extra?.transcript})
  }
  return result.sort((a,b)=>a.id.localeCompare(b.id))
}

export const unavailableVoice='A selected cast member is no longer available. Remove or replace them in Cast.'
export function selectedVoices(ids:string[]|undefined,people:Speaker[]){
  const selected:Speaker[]=[]
  for(const id of ids??[]){
    const person=people.find(p=>p.id===id)
    if(!person)return
    selected.push(person)
  }
  return selected
}

// Give the director names, never account IDs or files. Use distinct short labels for duplicate names.
export function castNames(selected:Speaker[]){
  const used=new Set<string>()
  return selected.map((p,i)=>{
    let name=p.name.slice(0,40).trim()
    if(used.has(normalize(name)))name='Speaker '+(i+1)
    let n=i+1
    while(used.has(normalize(name)))name='Speaker '+n++
    used.add(normalize(name))
    return name
  })
}

export function castFor(cut:Cut,people:Speaker[],model?:string){
  const bindings:Binding[]=[],labels:string[]=[]
  let issue:string|undefined
  const selected=selectedVoices(cut.direction?.participants,people)
  const pool=selected?.length?selected:people
  const names=castNames(selected??[])
  const keys=[...new Set(cut.shots.filter(s=>s.voice.trim()).map(speakerKey))]
  const assigned=new Map<string,Speaker>()
  const preset=new Set<string>()
  if(!selected)issue=unavailableVoice
  if(model===heygen&&selected){
    // Resolve explicit choices and name matches before assigning unnamed roles in speaking order.
    for(const key of keys){
      const choice=cut.direction?.voices?.find(v=>v.key===key)
      if(choice?.id==='preset'){preset.add(key);continue}
      const name=normalize(key)
      const named=names.findIndex(n=>normalize(n)===name)
      const matches=choice?pool.filter(p=>p.id===choice.id):named>=0?[selected[named]]:
        pool.filter(p=>normalize(p.name)===name||p.handle&&normalize(p.handle)===name)
      if(!choice&&!matches.length&&!name.includes(' '))matches.push(...pool.filter(p=>normalize(p.name).split(' ')[0]===name))
      const p=matches[0]
      if((choice&&!p)||matches.length>1&&(!p.digest||matches.some(x=>x.digest!==p.digest))){
        issue='Choose a voice sample for '+key+' or select Preset in Form.'
      }else if(p)assigned.set(key,p)
    }
    const unused=selected.filter(person=>![...assigned.values()].includes(person))
    for(const key of keys){
      const p=preset.has(key)?undefined:assigned.get(key)??unused.shift()
      if(p){
        labels.push(key+' · '+(selected.length||cut.direction?.voices?.some(v=>v.key===key)?p.name:'member sample'))
        bindings.push({key,id:p.id,fileId:p.fileId})
      }else if(selected.length&&!preset.has(key)){
        issue??='Choose a voice for '+key+' or add another member to Cast.'
      }else labels.push(key+' · preset')
    }
  }
  const token=model===heygen?createHash('sha256').update(JSON.stringify(bindings)).digest('hex'):undefined
  return {bindings,labels,issue,token}
}

/**
 * Who each speaker of a cut is, for their photo on the slides: the creator's explicit choice, then a name the director
 * was given, then a name or handle match, then the remaining cast in speaking order. Never decides a voice.
 */
export function castMembers(cut:Cut,people:Speaker[]){
  const members=new Map<string,Speaker>()
  const selected=selectedVoices(cut.direction?.participants,people)??[]
  const names=castNames(selected)
  const keys=[...new Set(cut.shots.filter(s=>s.voice.trim()).map(speakerKey))]
  const unused=[...selected]
  const take=(key:string,p:Speaker|undefined)=>{if(!p)return;members.set(key,p);const i=unused.indexOf(p);if(i>=0)unused.splice(i,1)}
  for(const key of keys){
    const choice=cut.direction?.voices?.find(v=>v.key===key)
    if(choice?.id==='preset')continue
    const name=normalize(key), named=names.findIndex(n=>normalize(n)===name)
    take(key,choice?people.find(p=>p.id===choice.id):named>=0?selected[named]:
      selected.find(p=>normalize(p.name)===name||p.handle&&normalize(p.handle)===name||normalize(p.name).split(' ')[0]===name))
  }
  for(const key of keys)if(!members.has(key)&&!cut.direction?.voices?.some(v=>v.key===key&&v.id==='preset'))take(key,unused[0])
  return members
}

export async function loadCast(data:Container,org:string,owner:string,solution:string|undefined,bindings:Binding[],
  read:(path:string,limit:number)=>Promise<Buffer|undefined>,convert:(bytes:Buffer)=>Promise<Buffer>){
  const samples=new Map<string,{audio:Buffer;transcript?:string}>()
  if(!bindings.length)return samples
  const members=await voiceDirectory(data,org,owner,solution)
  for(const entry of bindings){
    const person=members.find(m=>m.id===entry.id&&m.fileId===entry.fileId)
    if(!person)throw new VoiceError('A speaker sample changed. Refresh the video and check the cast.')
    const bytes=await read(samplePath(org,entry),4194305)
    if(!bytes?.length||bytes.length>4194304)throw new VoiceError('A speaker sample is unavailable. Check the member recording.')
    samples.set(entry.key,{audio:await convert(bytes),transcript:person.transcript??entry.transcript})
  }
  return samples
}
