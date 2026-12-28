import { active, isUser, uuidPattern, type RecordHeader } from './credentials.js'
import type { ModelCall } from './editor-chat.js'
import { settingList } from './published.js'
import { TEAM_MAX_MEMBERS, TEAM_MAX_RESPONDERS } from './teams.js'
import type { Database } from './store.js'

type Row = RecordHeader & { _etag?:string; solutionId?:string; name:string; description?:string; instruction?:string
  specialty?:string; defaultModel?:string; tagline?:string; avatar?:string; webSearch?:number; agentVersion?:number
  members?:{entityName:string; id:string}[]; maxResponders?:number; minMatch?:number
  contextIds?:string[]; instructionContextIds?:string[]; capabilityIds?:string[]; enabledToolNames?:string[]
  webSearchOptions?:object; agentIds?:string[]; memories?:unknown[]; fileIds?:string[]; sourceIds?:string[]
  llmRouter?:number; useDocuments?:number; sourceSearch?:number; visibility?:number; publishAudience?:number
  webSites?:string[]; subscriptions?:string[] }
type Policy = { id:string; revision:string; webSearch:number; requiresTools?:1 }
type Profile = Row & { value:{ teamId:string; revision:string; site:string; members:Policy[] } }
export type Seat = { id:string; name:string; role:string; photo?:string; description?:string; tagline?:string; instruction?:string
  webSearch:number; model?:string; executor:ModelCall['executor']; tools:boolean }
export type Roster = { id:string; name:string; description?:string; max:number; min:number; members:Seat[]
  executor:ModelCall['executor'] }

function seat(row:Row, executor:ModelCall['executor'], solutionId?:string, policy?:Policy):Seat|undefined {
  if (row.partitionKey!==executor.organizationId || row.organizationId!==executor.organizationId ||
      row.ownedBy!==executor.userId || row.solutionId!==solutionId || 'garbageBinAt' in row || !row.name) return
  // A profile grants only the exact published revision. A change (including revocation) invalidates it.
  if (policy) {
    if (![0,1,2].includes(policy.webSearch) || !policy.revision || policy.revision!==row._etag || policy.id!==row.id) return
  } else if (row.entityName!=='Member' || row.entityType!=='Agent' || row.agentVersion!==1 || row.status!==1 ||
      row.llmRouter || row.useDocuments || row.sourceSearch || row.contextIds?.length || row.instructionContextIds?.length ||
      row.webSearchOptions || row.agentIds?.length || row.memories?.length || row.fileIds?.length || row.sourceIds?.length ||
      row.enabledToolNames?.length || row.capabilityIds?.length) return
  return {id:row.id,name:row.name,role:row.specialty||'Team member',photo:row.avatar,tagline:row.tagline,description:row.description||row.tagline,
    instruction:row.instruction,model:row.defaultModel,webSearch:policy?.webSearch ?? row.webSearch ?? 0,
    executor,tools:policy?.requiresTools===1}
}

export async function personalSeat(db:Database, call:ModelCall, id:string) {
  const {resource:row}=await db.data.item(id,call.payer.organizationId).read<Row>()
  return row?.id===id ? seat(row,call.payer,call.solutionId) : undefined
}

export async function chatRoster(db:Database, call:ModelCall, id:string, publisher?:string):Promise<Roster|undefined> {
  const {payer,solutionId}=call
  const read = async (org:string) => (await db.data.item(id,org).read<Row>()).resource
  const own=await read(payer.organizationId)
  const org=own ? payer.organizationId : publisher
  if (!org) return
  const team=own ?? await read(org)
  if (!team || team.id!==id || team.partitionKey!==org || team.organizationId!==org || team.entityName!=='Team' ||
      team.solutionId!==solutionId || 'garbageBinAt' in team || !team.ownedBy || !team.members?.length ||
      team.members.length>TEAM_MAX_MEMBERS || !team.members.every(m=>m.entityName==='Agent' && uuidPattern.test(m.id)) ||
      new Set(team.members.map(m=>m.id)).size!==team.members.length) return
  const executor={organizationId:org,userId:team.ownedBy}
  const shared=org!==payer.organizationId || payer.userId!==team.ownedBy
  const {resource:profile}=await db.settings.item('team-chat-'+id,org).read<Profile>()
  const policy=profile?.value
  if (profile && (profile.entityName!=='Setting'||profile.entityType!=='TeamChatProfile'||profile.partitionKey!==org ||
      profile.organizationId!==org||profile.ownedBy!==team.ownedBy||profile.solutionId!==solutionId||
      'garbageBinAt' in profile || !policy?.revision || policy.teamId!==id || policy.revision!==team._etag ||
      !Array.isArray(policy.members) || policy.members.length!==team.members.length || policy.members.some((m,i)=>m?.id!==team.members![i].id))) return
  if (shared || profile) {
    if (org!==publisher || team.subscriptions?.length || team.webSites?.length!==1 ||
        (policy ? team.webSites[0]!==policy.site : team.visibility!==1 || team.publishAudience!==1)) return
    const [tenant,owner,sites]=await Promise.all([db.data.item(org,org).read<RecordHeader>(),
      db.data.item(team.ownedBy,org).read<RecordHeader>(),settingList(db,org,'setting-web-sites','WebSites','domains')])
    if (!active(tenant.resource,org,org) || tenant.resource.entityName!=='Organization' || tenant.resource.ownedBy!==team.ownedBy ||
        !active(owner.resource,org,team.ownedBy) || !isUser(owner.resource) || !sites.includes(team.webSites[0])) return
  }
  const ids=team.members.map(m=>m.id)
  const {resources:rows}=await db.data.items.query<Row>({query:'SELECT * FROM c WHERE ARRAY_CONTAINS(@ids,c.id)',
    parameters:[{name:'@ids',value:ids}]},{partitionKey:org}).fetchAll()
  const byId=new Map(rows.map(r=>[r.id,r]))
  const members:Seat[]=[]
  for(const [index,key] of ids.entries()){
    const row=byId.get(key)
    const member=row && seat(row,executor,solutionId,policy?.members[index])
    if (member) members.push(member)
    else if (policy) return
  }
  if (!members.length) return
  return {id,name:team.name,description:team.description,members,executor,
    max:Math.max(1,Math.min(TEAM_MAX_RESPONDERS,team.maxResponders??3)),min:team.minMatch??80}
}
