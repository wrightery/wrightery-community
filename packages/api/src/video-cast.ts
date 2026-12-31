import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import type {Container} from '@azure/cosmos'
import {owns,uuidPattern} from './credentials.js'
import type {Cut} from './videos.js'
import {heygen,speakerKey,VoiceError} from './video-voice.js'

export type Speaker={id:string;name:string;handle?:string;kind:string;fileId:string;digest?:string;transcript?:string;avatar?:string;sheetId?:string;gender?:string}
type Profile={id:string;entityName:string;entityType?:string;name?:string;firstName?:string;lastName?:string;handle?:string;avatar?:string;sheetId?:string;gender?:string;organizationId:string;partitionKey:string
  solutionId?:string;ownedBy?:string;createdBy?:string;pending?:boolean;garbageBinAt?:string}
type Recording=Profile & {memberId:string;fileId:string;digest?:string;transcript?:string}
export type Binding={key:string;id:string;fileId:string;transcript?:string}
export {speakerKey}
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
    const duplicate=selected.some((other,j)=>i!==j&&normalize(other.name.slice(0,40))===normalize(name))
    if(duplicate)name=p.handle&&p.handle.length<40?'@'+p.handle:'Speaker '+(i+1)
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
    if(!selected.length&&cut.direction?.voices?.some(v=>v.id!=='preset'&&!keys.includes(v.key)))
      issue='A saved voice no longer matches a speaker. Check the speaker labels and voice choices in Cast.'
    const panel=selected.length>2
    if(panel&&cut.shots.some(s=>s.voice.trim()&&!s.speaker?.trim()))
      issue='Choose a speaker on every spoken shot. A screen position cannot identify a panelist.'
    if(!issue&&selected.length>1&&cut.shots.some(s=>s.voice.trim()&&!s.speaker?.trim()&&!s.presenter&&!cut.direction?.voices?.some(v=>v.key===speakerKey(s))))
      issue='Choose a speaker for each spoken shot in Form. A line is missing its cast assignment.'
    if(!issue&&selected.length>1&&keys.length===1&&cut.shots.filter(s=>s.voice.trim()).length>1&&
        !cut.direction?.voices?.some(v=>v.key===keys[0]))
      issue='Every spoken line uses '+keys[0]+'. Check the speakers on your shots or confirm one voice for this role in Cast.'
    // Layout seats repeat on a panel. Only saved role bindings and unique names identify panelists.
    for(const key of keys){
      const choice=cut.direction?.voices?.find(v=>v.key===key)
      if(choice?.id==='preset'){preset.add(key);continue}
      const name=normalize(key)
      const named=names.findIndex(n=>normalize(n)===name)
      // Legacy two-seat scripts may begin with presenter 2.
      if(!choice&&selected.length===2&&/^Voice [12]$/.test(key)&&cut.shots.some(s=>!s.speaker&&s.presenter&&speakerKey(s)===key)){
        assigned.set(key,selected[Number(key.slice(-1))-1])
        continue
      }
      const matches=choice?pool.filter(p=>p.id===choice.id):named>=0?[selected[named]]:
        pool.filter(p=>normalize(p.name)===name||p.handle&&normalize(p.handle)===name)
      if(!choice&&!matches.length&&!name.includes(' '))matches.push(...pool.filter(p=>normalize(p.name).split(' ')[0]===name))
      const p=matches[0]
      if((choice&&!p)||matches.length>1&&(panel||!p.digest||matches.some(x=>x.digest!==p.digest))){
        issue='Choose a voice sample for '+key+' or select Preset in Form.'
      }else if(p)assigned.set(key,p)
    }
    const unused=selected.filter(person=>![...assigned.values()].includes(person))
    for(const key of keys){
      const p=preset.has(key)?undefined:assigned.get(key)??(panel?undefined:unused.shift())
      if(p){
        labels.push(key+' · '+(selected.length||cut.direction?.voices?.some(v=>v.key===key)?p.name:'member sample'))
        bindings.push({key,id:p.id,fileId:p.fileId})
      }else if(selected.length&&!preset.has(key)){
        issue??='Choose a voice for '+key+' in Cast, or set Speaker on the shot.'
      }else labels.push(key+' · preset')
    }
    const digests=selected.map(p=>p.digest).filter(Boolean)
    if(!issue&&new Set(digests).size<digests.length)
      issue='Two cast members have the same recording. Replace the duplicate sample in Cast.'
    const missing=missingRoles(cut,bindings)
    if(!issue&&missing.length){
      const absent=selected.filter(p=>missing.includes(p.id)).map(p=>p.name)
      issue='No assigned dialogue for '+absent.join(', ')+'. Check each speaker, or explicitly choose every speaking role under Voice for in Cast.'
    }
  }
  const token=model===heygen?createHash('sha256').update(JSON.stringify(bindings)).digest('hex'):undefined
  return {bindings,labels,issue,token}
}

// A saved automatic mapping (including legacy mappings) is never approval to silence a participant.
export function missingRoles(cut:Cut,bindings:Binding[]){
  const ids=cut.direction?.participants??[]
  const keys=new Set(cut.shots.filter(s=>s.voice.trim()).map(speakerKey))
  if(!keys.size||!ids.length)return []
  const spoken=new Set(bindings.filter(b=>keys.has(b.key)).map(b=>b.id))
  if([...keys].every(key=>cut.direction?.voices?.some(v=>v.key===key&&v.confirmed===1)))return []
  return ids.filter(id=>!spoken.has(id))
}

// The same person supplies both the picture and the voice. A coincidental directory
// match outside the selected cast never grants access to a member's picture.
export function castMembers(cut:Cut,people:Speaker[]){
  const members=new Map<string,Speaker>()
  const {bindings}=castFor(cut,people,heygen)
  for(const b of bindings){
    if(!cut.direction?.participants?.length&&!cut.direction?.voices?.some(v=>v.key===b.key&&v.id===b.id))continue
    const person=people.find(p=>p.id===b.id)
    if(person)members.set(b.key,person)
  }
  return members
}

export async function loadCast(data:Container,org:string,owner:string,solution:string|undefined,bindings:Binding[],
  read:(path:string,limit:number)=>Promise<Buffer|undefined>,convert:(bytes:Buffer)=>Promise<Buffer>){
  const samples=new Map<string,{audio:Buffer;transcript?:string}>()
  if(!bindings.length)return samples
  const members=await voiceDirectory(data,org,owner,solution)
  const owners=new Map<string,string>()
  for(const entry of bindings){
    const person=members.find(m=>m.id===entry.id&&m.fileId===entry.fileId)
    if(!person)throw new VoiceError('A speaker sample changed. Refresh the video and check the cast.')
    const bytes=await read(samplePath(org,entry),4194305)
    if(!bytes?.length||bytes.length>4194304)throw new VoiceError('A speaker sample is unavailable. Check the member recording.')
    const digest=createHash('sha256').update(bytes).digest('hex')
    if(owners.has(digest)&&owners.get(digest)!==entry.id)
      throw new VoiceError('Different speakers have identical audio samples. Check Cast before recording.')
    owners.set(digest,entry.id)
    samples.set(entry.key,{audio:await convert(bytes),transcript:person.transcript??entry.transcript})
  }
  return samples
}

// Keep generic roles such as Host and Guest with their original cast when an edit reorders dialogue.
// Reordering the cast itself or changing a voice choice is an explicit remap.
export function retainRoles(previous:Cut|undefined,next:Cut,people:Speaker[]){
  const d=next.direction
  if(!d?.participants?.length)return
  const rolesBefore=previous?.shots.filter(s=>s.voice.trim()).map(speakerKey)??[]
  const rolesNow=next.shots.filter(s=>s.voice.trim()).map(speakerKey)
  const changed=JSON.stringify([...new Set(rolesBefore)].sort())!==JSON.stringify([...new Set(rolesNow)].sort())||
    JSON.stringify(previous?.direction?.participants)!==JSON.stringify(d.participants)
  if(changed&&d.voices)d.voices=d.voices.map(({key,id})=>({key,id}))
  // Pin the resolved IDs for every size of cast. Older cuts may predate saved roles.
  const roles=new Set(rolesNow)
  const choices=(d.voices??[]).filter(v=>roles.has(v.key))
  if(previous&&JSON.stringify(previous.direction?.participants)===JSON.stringify(d.participants)&&
    JSON.stringify(previous.direction?.voices?.filter(v=>v.confirmed)??[])===JSON.stringify(d.voices?.filter(v=>v.confirmed)??[])){
    const before=castFor(previous,people,heygen)
    if(!before.issue)for(const {key,id} of before.bindings)
      if(roles.has(key)&&!choices.some(v=>v.key===key))choices.push({key,id})
  }
  if(choices.length)d.voices=choices
  else delete d.voices
  const resolved=castFor(next,people,heygen)
  if(!resolved.issue)for(const {key,id} of resolved.bindings)
    if(!choices.some(v=>v.key===key))choices.push({key,id})
  if(choices.length)d.voices=choices
}
