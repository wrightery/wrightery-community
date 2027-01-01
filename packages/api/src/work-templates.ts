import { randomUUID } from 'node:crypto'
import type { VideoJob, Work } from './videos.js'
import type { Direction } from './video-direction.js'
import type { Database } from './store.js'
import { uuidPattern } from './credentials.js'
import { allowed, condition, invalid, json, missing, objectWith } from './responses.js'
import { pageByChange, parsePage } from './paging.js'

// These are reusable instructions, never credentials, speakers or a grant to another team's tools.
const presets = [
  ['conversation','Two-person conversation','Choose two peers with complementary perspectives. Start with a concrete question. Let the other answer with an example, then trade a follow-up and a payoff. Alternate natural short turns, one speaker per shot. Keep each voice and appearance distinct.'],
  ['interview','Interview','A curious host asks one guest for a concrete experience. Follow up on a surprising detail and close with what the guest learned.'],
  ['roundtable','Roundtable','A moderator invites at least three specialists with different perspectives. Ask one question at a time, encourage responses to each other, then summarize agreement and dissent.'],
  ['debate','Debate','A moderator frames a precise claim. Two opposing speakers each present evidence, challenge a point and explain what would change their minds.'],
  ['bookclub','Book club','One host and at least three readers discuss ideas in the supplied book, each grounding an observation in a passage.'],
  ['briefing','Briefing','One or two presenters cover what happened, who it affects and what to watch next.'],
  ['explainer','Explainer','A teacher walks through one idea with a concrete example. Optionally let a curious partner ask a beginner’s question.'],
  ['qa','Q&A','A host asks questions grounded in the material. One or two experts answer and state the limits of each answer.'],
  ['desk','Daily desk','An anchor links three to five brief stories. Hand each to a relevant specialist for a concise takeaway.'],
  ['checkup','Stock checkup','A host asks analysts to assess the supplied evidence from different angles. A lead summarizes uncertainties. Never invent figures.'],
  ['founders','Founder story','Two friends explore a founder’s consequential decision, the turning point and the outcome.'],
  ['event','Behind the news','A storyteller and a curious friend trace an event in order and ask what caused it and whom it affects.'],
  ['scenes','Conversation in still scenes','Tell the story through full-frame still scenes. Keep the same speakers across locations. Cut between expressive reactions, wide views and details at natural pauses.'],
  ['commercial','Product commercial','Turn the brief into a short product film. Open on a distinctive detail, demonstrate one supported benefit in context and finish on the product. Keep its shape, materials and color consistent. Leave room for approved copy.'],
  ['silent','Silent comedy animation','No speech, narration or captions. Establish where the characters are. Show anticipation, one clear action and a pause for a reaction. Keep movement and silhouettes consistent across cuts.'],
].map(([key,title,body])=>({id:'preset:'+key,title,body,version:'1'}))

type Casting = {teamId:string; teamName:string; cast:string}
type Setup = Pick<Direction,'type'|'format'|'production'|'sound'|'mood'|'pace'|'videoModel'|'voiceModel'>
type Snapshot = {id:string; title:string; body:string; version:string; videoSettings?:Setup}
type Example = {videoId:string; renderId:string}
function setupOf({type=0,format=0,production=0,sound=0,mood=0,pace=0,videoModel,voiceModel}:Direction={}):Setup {
  return {type,format,production,sound,mood,pace,videoModel,voiceModel}
}
type Row = {id:string; organizationId:string; partitionKey:string; createdBy:string; entityName:string; entityType:string
  solutionId?:string; draftVersion?:number; name:string; markdown?:string; updatedAt:string; _etag:string
  videoSettings?:Setup; example?:Example; templateRelease?:Snapshot; workTemplate?:Snapshot & {solutionId?:string; casting?:Casting} }
const snapshot = (row:Row):Snapshot => ({id:row.id,title:row.name,body:row.markdown??'',version:row.updatedAt,...(row.videoSettings?{videoSettings:row.videoSettings}:{})})
const publicFields = ({id,title,body,version,videoSettings}:Snapshot) => ({id,title,body,version,...(videoSettings?{videoSettings}:{})})
export function selectedTemplate(row:Pick<Row,'workTemplate'>,solutionId?:string) {
  return row.workTemplate && row.workTemplate.solutionId===solutionId ? {...publicFields(row.workTemplate),casting:row.workTemplate.casting} : null
}

export function workTemplates(db:Database,org:string,user:string,app:string|undefined,publisher:string|undefined,admin:()=>Promise<boolean>) {
  const read = async (id:string,space:string) => {
    const {resource:r}=await db.data.item(id,space).read<Row>()
    if (!r || r.id!==id || r.organizationId!==space || r.partitionKey!==space || 'garbageBinAt' in r ||
      (r.draftVersion!==undefined && (r.draftVersion!==1 || r.solutionId!==app))) return
    if(r.entityName==='Context' && ['Article','Audio','Book','Post','Video','Template'].includes(r.entityType) ||
      r.entityName==='Artifact' && r.entityType==='Document') return r
  }
  // Resolve the file only for its owner. Never store signed links or publish private samples with a shared template.
  const videoFor = async (id:string) => {
    if(!uuidPattern.test(id))return
    const work=await read(id,org) as Work|undefined
    if(work?.entityType==='Video' && work.draftVersion===1 && work.ownedBy===user && work.createdBy===user)return work
  }
  const renderFor = async (id:string,renderId?:string) => {
    if(!renderId || !uuidPattern.test(renderId))return
    const {resource:job}=await db.data.item(renderId,org).read<VideoJob>()
    if(job?.entityName==='VideoRender' && job.id===renderId && job.status===1 && job.organizationId===org &&
      job.ownedBy===user && job.workId===id && job.solutionId===app && !('garbageBinAt' in job))return job
  }
  // Older templates have no example pointer. A video using this template in the viewer's
  // own library can illustrate it, but is not necessarily the video the template came from.
  const libraryExample=async (template:Snapshot, current:string) => {
    const fromWork=async (id:string) => {
      const work=await videoFor(id)
      if(!work || selectedTemplate(work,app)?.id!==template.id)return
      for(const renderId of new Set([work.renderId,work.lastVideo])){
        const job=await renderFor(id,renderId)
        if(job)return {videoId:id,renderId:job.id,settings:setupOf(job.cut.direction)}
      }
    }
    const here=await fromWork(current)
    if(here)return here
    const parameters=[{name:'@org',value:org},{name:'@user',value:user},{name:'@template',value:template.id}]
    if(app)parameters.push({name:'@app',value:app})
    const {resources}=await db.data.items.query<{id:string}>({
      query:`SELECT TOP 5 c.id FROM c WHERE c.organizationId=@org AND c.createdBy=@user AND c.ownedBy=@user
        AND c.entityName='Context' AND c.entityType='Video' AND c.draftVersion=1 AND NOT IS_DEFINED(c.garbageBinAt)
        AND c.workTemplate.id=@template AND (IS_DEFINED(c.renderId) OR IS_DEFINED(c.lastVideo))
        AND ${app?'c.solutionId=@app':'NOT IS_DEFINED(c.solutionId)'} ORDER BY c.updatedAt DESC`, parameters
    },{partitionKey:org}).fetchAll()
    for(const item of resources.slice(0,5)) {
      if(item.id===current)continue
      const match=await fromWork(item.id)
      if(match)return match
    }
  }
  async function resolve(key:string):Promise<Snapshot|undefined> {
    if(key.startsWith('preset:'))return presets.find(p=>p.id===key)
    const shared=key.startsWith('shared:')
    const id=shared?key.slice(7):key
    const space=shared?publisher:org
    if(!space || !uuidPattern.test(id))return
    const row=await read(id,space)
    if(row?.entityType!=='Template' || row.draftVersion!==1)return
    if(!shared)return row.createdBy===user?snapshot(row):undefined
    return row.templateRelease && {...publicFields(row.templateRelease),id:key}
  }
  return async (req:Request,id:string) => {
    let row:Row|undefined=await read(id,org)
    if(!row || row.createdBy!==user)return missing()
    // The Works list authorizes legacy records by creator and organization.
    // Keep per-app choices separate from the original chapter-based record.
    const legacy=row.draftVersion===undefined
    let create=false
    if(legacy){
      if(row.entityType==='Template' || row.entityType==='Video')return missing()
      const binding='work-template-'+(app??'')+'-'+id
      const {resource:choice}=await db.data.item(binding,org).read<Row & {workId:string}>()
      if(choice && (choice.entityName!=='WorkTemplateSelection' || choice.workId!==id || choice.createdBy!==user ||
        choice.solutionId!==app || choice.partitionKey!==org || choice.organizationId!==org))return missing()
      create=!choice
      row=choice??{id:binding,entityName:'WorkTemplateSelection',entityType:row.entityType,organizationId:org,
        partitionKey:org,createdBy:user,solutionId:app,updatedAt:row.updatedAt,name:'',_etag:''}
    }
    const query=new URL(req.url).searchParams
    const publishing=row.entityType==='Template'
    const canShare=publishing && row.draftVersion===1 && publisher===org && await admin()
    if(req.method==='GET'){
      const key=query.get('preview')
      if(key!==null){
        const template=await resolve(key)
        if(!template)return missing()
        const original=uuidPattern.test(key)?await read(key,org):undefined
        let sample:string|undefined
        let library=false
        if(db.sourceFiles && !key.startsWith('preset:')){
          try {
            const originalRef=original?.createdBy===user?original.example:undefined
            let ref=originalRef && await videoFor(originalRef.videoId) && await renderFor(originalRef.videoId,originalRef.renderId)
              ? originalRef : undefined
            if(!ref) {
              ref=await libraryExample(template,id)
              library=!!ref
            }
            if(ref)sample=await db.sourceFiles.readUrl(org+'/videos/'+ref.videoId+'/'+ref.renderId+'.mp4',1800)
          } catch { /* A storage outage should not prevent reading the template. */ }
        }
        return json({template,sample,library})
      }
      const list=query.get('list')
      if(!list)return json({version:row.updatedAt,...(canShare?{saved:snapshot(row)}:{}),selected:selectedTemplate(row,app),canShare,shared:publishing && !!row.templateRelease})
      if(list!=='mine' && list!=='shared')return invalid()
      const shared=list==='shared', space=shared?publisher:org
      const page=parsePage(query,50)
      if(typeof page==='string')return invalid()
      const q=query.get('q')?.trim().slice(0,200)??''
      const defaults=shared && !page.time ? presets.filter(p=>p.title.toLowerCase().includes(q.toLowerCase())).map(({id,title})=>({id,title})):[]
      if(!space)return json({items:defaults,next:null})
      const where=["c.entityName='Context'","c.entityType='Template'",'c.draftVersion=1','c.organizationId=@org',
        'NOT IS_DEFINED(c.garbageBinAt)',app?'c.solutionId=@app':'NOT IS_DEFINED(c.solutionId)',
        shared?'IS_DEFINED(c.templateRelease)':'c.createdBy=@user']
      const args=[{name:'@org',value:space}]
      if(!shared)args.push({name:'@user',value:user})
      if(app)args.push({name:'@app',value:app})
      const title=shared?'c.templateRelease.title':'c.name'
      if(q){where.push('CONTAINS('+title+',@q,true)');args.push({name:'@q',value:q})}
      const result=await pageByChange<{id:string;updatedAt:string;title:string}>(db,space,page,where,args,'c.id,c.updatedAt,'+title+' AS title')
      return json({items:[...defaults,...result.rows.map(r=>({id:(shared?'shared:':'')+r.id,title:r.title}))],next:result.next})
    }
    if(req.method!=='PUT')return allowed('GET, PUT')
    const input=await req.json().catch(()=>null)
    const changed={...row}
    if(publishing && objectWith(input,['videoId','revision']) && 'videoId' in input){
      if(row.draftVersion!==1 || typeof input.videoId!=='string')return invalid()
      const work=await videoFor(input.videoId)
      const cut=work?.cuts?.find(c=>c.revision===input.revision)
      if(!work || !cut)return missing()
      changed.videoSettings=setupOf(cut.direction)
      delete changed.example
      for(const renderId of [work.renderId,work.lastVideo]){
        const job=await renderFor(work.id,renderId)
        if(job?.cut.revision===cut.revision){changed.example={videoId:work.id,renderId:job.id};break}
      }
    }else if(publishing){
      if(!canShare || !objectWith(input,['share','version']) || typeof input.share!=='boolean')return missing()
      if(input.share){
        if(!row.markdown?.trim() || row.markdown.length>12000)return json({message:'Share a template with 1 to 12,000 characters.'},400)
        if(row.updatedAt!==input.version)return json({message:'Reload this template before sharing.'},409)
        changed.templateRelease=snapshot(row)
      }else delete changed.templateRelease
    }else if(objectWith(input,['casting']) && 'casting' in input){
      const casting=input.casting
      if(!changed.workTemplate || !selectedTemplate(row,app))return invalid()
      if(casting!==null && (!objectWith(casting,['teamId','teamName','cast']) ||
        typeof casting.teamId!=='string' || !uuidPattern.test(casting.teamId) ||
        typeof casting.teamName!=='string' || casting.teamName.length>200 ||
        typeof casting.cast!=='string' || !casting.cast.trim() || casting.cast.length>3000))return invalid()
      changed.workTemplate={...changed.workTemplate,casting:(casting as Casting|null)??undefined}
    }else{
      if(!objectWith(input,['templateId','instructions','version']))return invalid()
      const editing='instructions' in input || 'version' in input
      if(editing && (row.entityType!=='Video' || typeof input.templateId!=='string' ||
        typeof input.version!=='string' || typeof input.instructions!=='string'))return invalid()
      if(input.templateId===null)delete changed.workTemplate
      else{
        if(typeof input.templateId!=='string')return invalid()
        // Reopening an applied template edits only the snapshot attached to this video.
        // Keep its cast and settings. Never modify the source template or a shared preset.
        const attached=selectedTemplate(row,app)
        const same=editing && attached?.id===input.templateId
        const original=same?attached:await resolve(input.templateId)
        if(!original)return missing()
        if(editing && input.version!==original.version)
          return json({message:'The template changed. Reopen the preview to review the latest version.'},409)
        const selection={...original}
        if(typeof input.instructions==='string' && input.instructions!==original.body){
          selection.body=input.instructions
          selection.version=randomUUID()
        }
        if(!selection.body.trim())return json({message:'Write and save this template before using it.'},400)
        if(selection.body.length>12000)return json({message:'Shorten the template to 12,000 characters before using it.'},413)
        if(!same && row.entityType==='Video' && !selection.videoSettings && !selection.id.startsWith('preset:')){
          // Only reuse an example from this member's own library. Never copy identity or cast data.
          const found=await libraryExample(selection,id).catch(()=>undefined)
          if(found)selection.videoSettings=found.settings
        }
        changed.workTemplate={...selection,solutionId:app}
      }
    }
    if(Buffer.byteLength(JSON.stringify(changed))>1900000)return json({message:'This work is too large.'},413)
    if(create){
      const {_etag,...selection}=changed
      await db.data.items.create({...selection,workId:id,ownedBy:user,createdAt:new Date().toISOString()})
    }else await db.data.item(row.id,org).replace(changed,condition(row))
    return json({selected:selectedTemplate(changed,app),canShare,shared:!!changed.templateRelease})
  }
}
