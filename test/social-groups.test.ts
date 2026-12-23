import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createApi, openOrganization } from '@wrightery/api'
import { client, fixture } from '@wrightery/api/testing'

test('social groups require a member, strict input and an owner in the same application', async () => {
  const f = fixture()
  const [owner,other] = f.members
  const api = createApi(openOrganization(f.organizationId,f.db,() => 'coast'))
  const alice = client(api,owner.token)
  const bob = client(api,other.token)
  const base = '/social-groups'
  const id = randomUUID()
  const path = base+'/'+id
  const row = {id,name:'Clips',accounts:[],entityName:'SocialGroup',createdBy:owner.userId,
    solutionId:'coast',organizationId:f.organizationId,partitionKey:f.organizationId}
  f.rows.set(id,row)
  assert.equal((await client(api,f.orgKey.token)(base)).status,404)
  assert.equal((await alice(path)).status,200)
  for (const method of ['GET','PUT','DELETE']) assert.equal((await bob(path,method,method === 'PUT' ? {name:'Other',accounts:[]} : undefined)).status,404)
  for (const change of [{partitionKey:'other'},{organizationId:'other'},{solutionId:'other'},
      {entityName:'Source'},{garbageBinAt:'now'}]) {
    f.rows.set(id,{...row,...change})
    assert.equal((await alice(path)).status,404)
  }
  for (const data of [{name:'',accounts:[]},{name:'Group',accounts:Array(101).fill({network:'x',handle:'user'})},
    {name:'Group',accounts:[{network:'other',handle:'user'}]},{name:'Group',accounts:[{network:'x',handle:'@@'}]},
    {name:'Group',accounts:[],createdBy:other.userId}])
    assert.equal((await alice(base,'POST',data)).status,400)
})
