import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createApi, openOrganization } from '@wrightery/api'
import { client, fixture } from '@wrightery/api/testing'

test('source results are personal, bounded and only replaced by valid lists', async () => {
  const f = fixture()
  const api = createApi(openOrganization(f.organizationId,f.db))
  const alice = client(api,f.members[0].token), bob = client(api,f.members[1].token)
  const path = '/source-mines/'+randomUUID()
  const topic = { kind:0, title:'One', hook:'Example', passages:['The opening line'] }
  const result = { revision:'a'.repeat(64), section:0, topics:[topic] }
  assert.equal((await client(api,f.orgKey.token)(path)).status,404)
  assert.deepEqual(await (await alice(path)).json(),{})
  assert.equal((await alice(path,'PUT',result)).status,200)
  assert.deepEqual(await (await bob(path)).json(),{})
  for (const change of [{topics:[{...topic,kind:'fact'}]}, {topics:Array(9).fill(topic)},
    {ownedBy:f.members[1].userId},{section:-1},{sourceText:'no'},{revision:null}])
    assert.equal((await alice(path,'PUT',{...result,...change})).status,400)
  assert.deepEqual((await (await alice(path)).json()).result,result)
  assert.equal((await alice(path,'PUT',{...result,topics:[]})).status,200)
  assert.deepEqual((await (await alice(path)).json()).result.topics,[])
  assert.equal((await alice(path,'DELETE')).status,204)
  assert.deepEqual(await (await alice(path)).json(),{})
})
