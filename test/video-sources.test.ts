import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createApi, openOrganization } from '@wrightery/api'
import { client, fixture } from '@wrightery/api/testing'

function setup() {
  const f = fixture()
  const api = createApi(openOrganization(f.organizationId,f.db))
  const jobs: string[][] = []
  const blobs = new Map<string,Buffer<ArrayBuffer>>()
  f.db.sourceFiles = {
    indexing:true, frames:undefined,
    removePrefix: async () => assert.fail("unexpected file removal"),
    putVideo: async () => assert.fail('a linked source must not upload video bytes'),
    video: async (...ids) => { jobs.push(ids) },
    read: async path => blobs.get(path),
    index: async () => assert.fail('must not index an unprocessed video'),
    put: async () => assert.fail('the API should not download video bytes'),
    remove: async () => {},
    readUrl: async () => assert.fail('a video source is never served by address'),
  }
  return { f,jobs,blobs,author:client(api,f.members[0].token),reader:client(api,f.members[1].token),app:client(api,f.orgKey.token) }
}
const input = {kind:'video',authorized:true,url:'https://www.instagram.com/reels/abcd_Ef/?track=private'}

test('Reject non-video URLs, missing consent and disabled workers before creating a source',async () => {
  const { f, jobs, author, app } = setup()
  const size = f.rows.size
  for (const url of ['http://localhost/x','https://www.instagram.com/user','https://www.tiktok.com/@foo/photo/1234567890',
    'https://instagram.com.evil.org/reel/abcd_Ef/','https://me@instagram.com/reel/abcd_Ef/','https://tiktok.com:8443/t/abcdEf/'])
    assert.equal((await author('/sources','POST',{...input,url})).status,400)
  assert.equal((await author('/sources','POST',{...input,authorized:false})).status,400)
  assert.equal((await app('/sources','POST',input)).status,404)
  f.db.sourceFiles!.video = undefined
  assert.equal((await author('/sources','POST',input)).status,503)
  assert.equal(f.rows.size,size)
  assert.equal(jobs.length,0)
})

test('Private job payload, authorized library, retry ownership, task-bound DNA and report',async () => {
  const { f,jobs,blobs,author,reader } = setup()
  const response = await author('/sources','POST',input)
  assert.equal(response.status,202)
  const {source,jobId} = await response.json()
  assert.equal(source.status,3)
  assert.equal(source.entityType,'Instagram')
  assert.equal(source.url,'https://www.instagram.com/reel/abcd_Ef/')
  const path = '/sources/'+source.id
  const row = f.rows.get(source.id)!
  assert.deepEqual(jobs[0].slice(0,5),[jobId,f.organizationId,f.members[0].userId,source.id,row.documentId])
  assert.equal((await author(path+'/dna')).status,404)
  assert.equal((await author(path+'/process','POST',{})).status,400)
  assert.equal((await author(path+'/retry-transcript','POST',{})).status,400)
  assert.equal((await author(path,'PATCH',{markdown:'premature'})).status,400)
  row.status = -1
  assert.equal((await reader(path+'/retry-transcript','POST',{})).status,404)
  const retry = await author(path+'/retry-transcript','POST',{})
  assert.equal(retry.status,202)
  const next = (await retry.json()).jobId
  assert.notEqual(next,jobId)
  assert.equal(jobs.length,2)
  const key = f.organizationId+'/sources/'+source.id+'/'
  const saved = f.rows.get(source.id)!
  Object.assign(saved,{videoReady:1,status:1})
  blobs.set(key+'source.md',Buffer.from('# Sea'))
  blobs.set(key+'video-dna.json',Buffer.from(JSON.stringify({taskId:jobId})))
  assert.equal((await reader(path+'/dna')).status,404)
  blobs.set(key+'video-dna.json',Buffer.from(JSON.stringify({taskId:next,dna:{summary:'Sea'}})))
  assert.equal((await (await reader(path+'/dna')).json()).dna.dna.summary,'Sea')
  assert.equal((await (await reader(path)).json()).markdown,'# Sea')
  saved.solutionId='another'
  assert.equal((await reader(path+'/dna')).status,404)
})

test('TikTok short and long URLs, YouTube and failed queue delivery',async () => {
  const { f,jobs,author } = setup()
  for (const url of ['https://vm.tiktok.com/ABCde1/','https://vt.tiktok.com/ABCde2',
    'https://www.tiktok.com/t/ZABC123/','https://www.tiktok.com/@writer/video/1234567890123456789']) {
    const r = await author('/sources','POST',{...input,url,title:'Notes'})
    assert.equal(r.status,202)
    assert.equal((await r.json()).source.entityType,'TikTok')
  }
  const video = await author('/sources','POST',{...input,kind:'youtube',url:'https://youtu.be/abcd1234567'})
  assert.equal((await video.json()).source.url,'https://www.youtube.com/watch?v=abcd1234567')
  assert.equal(jobs.length,5)
  f.db.sourceFiles!.video=async () => {throw Error('queue failed')}
  const failed = await author('/sources','POST',input)
  assert.equal(failed.status,503)
  assert.equal(f.rows.get((await failed.json()).sourceId)?.status,-1)
})

test('Only an explicit numeric choice on a social clip authorizes a hosted fallback',async () => {
  const {f,jobs,author} = setup()
  for (const hostedFallback of [true,0,'1',null]) {
    assert.equal((await author('/sources','POST',{...input,hostedFallback})).status,400)
  }
  assert.equal((await author('/sources','POST',{...input,url:'https://youtu.be/abcdefghijk',hostedFallback:1})).status,400)
  for (const choice of [{},{hostedFallback:1},{hostedFallback:-1}]) {
    const res = await author('/sources','POST',{...input,...choice})
    assert.equal(res.status,202)
    const {source} = await res.json()
    assert.equal(f.rows.get(source.id)?.hostedFallback,choice.hostedFallback)
  }
  assert.equal(jobs.length,3)
})

test('a saved-only link never falls back to a paid analysis when the report disappears',async()=>{
  const {author,jobs}=setup()
  const r=await author('/sources','POST',{...input,reuse:2})
  assert.equal(r.status,409)
  assert.equal(jobs.length,0)
})
