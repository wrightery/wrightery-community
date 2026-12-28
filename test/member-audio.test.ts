import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createApi, openOrganization, type Database } from '@wrightery/api'
import { fixture } from '@wrightery/api/testing'

function setup() {
  const f = fixture()
  const [owner,other] = f.members
  const api = createApi(openOrganization(f.organizationId,f.db))
  const blobs = new Map<string, Buffer>()
  f.db.sourceFiles = {
    put: async (path: string, data: Buffer) => { blobs.set(path,data) },
    read: async (path: string) => blobs.get(path),
    remove: async (path: string) => { blobs.delete(path) }
  } as unknown as Database['sourceFiles']
  function call(id: string, method='GET', bytes?: Buffer, who=owner, type='audio/wav') {
    return api(new Request('https://api.test/api/v1/me/members/'+id+'/audio-sample', {
      method, headers: { authorization: 'Bearer '+who.token,'content-type': type },
      ...(bytes ? { body: new Uint8Array(bytes) } : {})
    }))
  }
  function add(entityType: string) {
    const id = randomUUID()
    f.rows.set(id,{ id, entityName:'Member',entityType, ownedBy:owner.userId,
      organizationId:f.organizationId,partitionKey:f.organizationId })
    return id
  }
  return { f, owner, other, blobs, call, add }
}

const wave = Buffer.concat([Buffer.from('RIFF'),Buffer.alloc(4),Buffer.from('WAVEfmt '),Buffer.alloc(40)])
test('private clips persist, replace atomically and delete for all three member kinds', async () => {
  const {f,owner,other,blobs,call,add} = setup()
  for (const id of [owner.userId,add('Agent'),add('Human')]) {
    assert.equal((await call(id)).status,204)
    assert.equal((await call(id,'PUT',wave)).status,204)
    const row = f.rows.get('member-audio-'+id)!
    assert.equal(row.ownedBy,owner.userId)
    assert.equal(row.modifiedBy,owner.userId)
    assert.equal(blobs.size,1)
    const response=await call(id)
    assert.equal(response.headers.get('content-type'),'audio/wav')
    assert.match(response.headers.get('cache-control')!,/no-store/)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),wave)
    for (const who of [other,f.orgKey]) for (const verb of ['GET','PUT','DELETE']) {
      assert.equal((await call(id,verb,verb==='PUT'?wave:undefined,who)).status,404)
    }
    const webm = Buffer.concat([Buffer.from('1a45dfa3','hex'),Buffer.from('webm ... A_OPUS sample')])
    assert.equal((await call(id,'PUT',webm,owner,'audio/webm;codecs=opus')).status,204)
    assert.equal(blobs.size,1)
    assert.deepEqual(Buffer.from(await (await call(id)).arrayBuffer()),webm)
    assert.equal((await call(id,'DELETE')).status,204)
    assert.equal(blobs.size,0)
    assert.equal((await call(id)).status,204)
  }
})

test('bad input, unavailable storage, foreign or removed members never grant access', async () => {
  const {f,call,add,owner,blobs}=setup()
  const id=add('Agent'), member=f.rows.get(id)!
  assert.equal((await call(id,'POST')).status,405)
  assert.equal((await call(id,'PUT',Buffer.alloc(4*1024*1024+1))).status,413)
  assert.equal((await call(id,'PUT',Buffer.from('<html>pretending to be audio</html>'))).status,415)
  assert.equal((await call(id,'PUT',wave,owner,'audio/mpeg')).status,415)
  assert.equal((await call(add('Team'),'PUT',wave)).status,404)
  assert.equal(blobs.size,0)
  for(const change of [{solutionId:'different'},{partitionKey:randomUUID()},{organizationId:randomUUID()},
    {garbageBinAt:'now'},{pending:true},{ownedBy:randomUUID()}]){
    f.rows.set(id,{...member,...change})
    assert.equal((await call(id,'PUT',wave)).status,404)
  }
  f.rows.set(id,member)
  f.db.sourceFiles=undefined
  assert.equal((await call(id)).status,503)
})

test('concurrent replacements keep the winning blob and retire the loser', async () => {
  const {call,add,blobs}=setup()
  const id=add('Agent')
  assert.equal((await call(id,'PUT',wave)).status,204)
  const clips=[1,2].map(n=>Buffer.concat([wave,Buffer.from([n])]))
  const statuses=await Promise.all(clips.map(async b=>(await call(id,'PUT',b)).status))
  assert.deepEqual([...statuses].sort(),[204,409])
  assert.equal(blobs.size,1)
  assert.deepEqual(Buffer.from(await (await call(id)).arrayBuffer()),clips[statuses.indexOf(204)])
})
