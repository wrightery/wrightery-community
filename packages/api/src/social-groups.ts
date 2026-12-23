import { randomUUID } from 'node:crypto'
import { uuidPattern } from './credentials.js'
import { allowed, badBody, condition, invalid, json, missing, objectWith } from './responses.js'
import type { Database } from './store.js'

type Account = { network:string; handle:string; name?:string }
type Group = { id:string; name:string; accounts:Account[]; createdAt:string; updatedAt:string }
type Row = Group & { entityName:string; partitionKey:string; organizationId:string; createdBy:string; solutionId?:string; _etag:string }
const networks = new Set(['youtube','instagram','tiktok','x'])
const taken = () => json({ error:'id-taken' },409)
const project = ({id,name,accounts,createdAt,updatedAt}: Group) => ({id,name,accounts,createdAt,updatedAt})

function accountsOf(items: unknown) {
  if (!Array.isArray(items) || items.length > 100) return
  const accounts = new Map<string,Account>()
  for (const item of items) {
    if (!objectWith(item,['network','handle','name'])) return
    const { network,handle,name } = item
    if (typeof network !== 'string' || !networks.has(network) || typeof handle !== 'string' ||
        name !== undefined && (typeof name !== 'string' || name.trim().length > 80)) return
    const clean = handle.trim().replace(/^@+/,'').trim()
    if (!/^[a-z0-9._-]{1,100}$/i.test(clean)) return
    const key = network+':'+clean.toLowerCase()
    if (!accounts.has(key)) accounts.set(key,{ network,handle:clean,...(name?.trim() ? {name:name.trim()} : {}) })
  }
  return [...accounts.values()]
}

// A social group is private to the member, including inside a shared organization.
export function socialGroups(db: Database, org: string, owner: string, solutionId?: string) {
  const scope = `c.partitionKey=@org AND c.organizationId=@org AND c.entityName='SocialGroup'
    AND c.createdBy=@owner AND NOT IS_DEFINED(c.garbageBinAt)
    AND ${solutionId ? 'c.solutionId=@app' : 'NOT IS_DEFINED(c.solutionId)'}`
  const parameters = [{name:'@org',value:org},{name:'@owner',value:owner},
    ...(solutionId ? [{name:'@app',value:solutionId}] : [])]
  const query = async <T>(sql: string) => (await db.data.items.query<T>({query:sql,parameters},{partitionKey:org}).fetchAll()).resources
  return async (request: Request, target?: string) => {
    const { method } = request
    if (new URL(request.url).searchParams.size) return invalid()
    if (!target && method === 'GET') {
      const groups = await query<Group>(`SELECT TOP 50 c.id,c.name,c.accounts,c.createdAt,c.updatedAt FROM c WHERE ${scope} ORDER BY c.updatedAt DESC`)
      return json({groups:groups.map(project)})
    }
    if (target ? !['GET','PUT','DELETE'].includes(method) : method !== 'POST')
      return allowed(target ? 'GET, PUT, DELETE' : 'GET, POST')
    const saving = method === 'POST' || method === 'PUT'
    const data = saving ? await request.json().catch(() => null) : {}
    if (!objectWith(data,target ? ['name','accounts'] : ['id','name','accounts'])) return badBody()
    const id = target ?? (data.id === undefined ? randomUUID() : data.id)
    if (typeof id !== 'string' || !uuidPattern.test(id)) return target ? missing() : badBody()
    const item = db.data.item(id,org)
    const {resource:old} = await item.read<Row>()
    if (old && (old.id !== id || old.entityName !== 'SocialGroup' || old.organizationId !== org ||
        old.partitionKey !== org || old.createdBy !== owner || old.solutionId !== solutionId || 'garbageBinAt' in old))
      return target ? missing() : taken()
    if (target && !old) return missing()
    if (old && method === 'GET') return json({group:project(old)})
    if (old && method === 'DELETE') {
      await item.delete(condition(old))
      return json({deleted:true})
    }
    const accounts = accountsOf(data.accounts)
    if (!accounts || typeof data.name !== 'string' || !data.name.trim() || data.name.trim().length > 80) return badBody()
    const now = new Date().toISOString()
    const row = { ...(old ?? { id,entityName:'SocialGroup',partitionKey:org,organizationId:org,solutionId,
      createdBy:owner,ownedBy:owner,createdAt:now }), name:data.name.trim(),accounts,updatedAt:now,updatedBy:owner }
    if (old) await item.replace(row,condition(old))
    else {
      const [count] = await query<number>(`SELECT VALUE COUNT(1) FROM c WHERE ${scope}`)
      if (count >= 50) return json({error:'groups-full'},409)
      try { await db.data.items.create(row) }
      catch (error) {
        if ((error as {code?:number}).code === 409) return taken()
        throw error
      }
    }
    return json({group:project(row)})
  }
}
