import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createApi, openOrganization } from '@wrightery/api'
import { client, fixture } from '@wrightery/api/testing'

test('organization library shares explicit sources only and does not grant access to another author’s work', async () => {
  const f = fixture()
  const [author,reader] = f.members
  const api = createApi(openOrganization(f.organizationId,f.db))
  const alice = client(api,author.token), bob = client(api,reader.token)
  const app = client(api,f.orgKey.token)
  const id = randomUUID(), work = randomUUID()
  const path = '/sources/' + id
  const docs = '/v1/works/' + work + '/documents'
  const common = { organizationId:f.organizationId,partitionKey:f.organizationId,createdBy:author.userId }
  const source = { ...common, id, entityName:'Source', entityType:'Content', title:'Notes', markdown:'Private', status:1 }
  f.rows.set(id,source)
  f.rows.set(work,{...common,id:work,entityName:'Context',entityType:'Book',draftVersion:1})
  assert.equal((await alice(path)).status,404)
  assert.equal((await bob(path)).status,404)
  f.rows.set(id,{...source,sourceVersion:1})
  assert.equal((await app(path)).status,404)
  assert.equal((await bob(path)).status,200)
  assert.equal((await bob(path,'PATCH',{title:'Changed'})).status,404)
  Object.assign(f.rows.get(id)!,{_etag:'stored'})
  assert.ok((await alice(path,'PATCH',{tags:['Animals','小狗']})).ok)
  assert.deepEqual((await (await alice(path)).json()).source.tags,['Animals','小狗'])
  assert.equal((await alice(path,'PATCH',{tags:['']})).status,400)
  assert.ok((await alice(path,'PATCH',{tags:[]})).ok)
  assert.equal((await bob(docs)).status,404)
  assert.equal((await alice(docs+'/'+id)).status,404)
  assert.equal((await alice(docs,'POST',{sourceIds:[id],organizationId:f.organizationId})).status,400)
  assert.equal((await alice(docs,'POST',{sourceIds:Array(51).fill(id)})).status,400)
  f.rows.get(work)!.sourceIds = [id]
  assert.equal((await (await alice(docs+'/'+id)).json()).markdown,'Private')
  for (const invalid of [{partitionKey:randomUUID()},{organizationId:randomUUID()},{garbageBinAt:'now'},
    {solutionId:'different'},{status:2},{entityName:'Document'}]) {
    f.rows.set(id,{ ...source,sourceVersion:1,...invalid })
    assert.equal((await bob(path)).status,404)
    assert.equal((await alice(docs+'/'+id)).status,404)
  }
})
