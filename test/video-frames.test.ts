import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createApi, openOrganization } from '@wrightery/api'
import { client, fixture } from '@wrightery/api/testing'

// Reference pictures (Gary, 2026-12-30): only when asked, and always for an owner (a Video) that keeps and deletes them.
function setup() {
  const f = fixture()
  const api = createApi(openOrganization(f.organizationId,f.db))
  const [alice,bob] = f.members.map(m => client(api,m.token))
  const dna: string[][] = [], frames: string[][] = [], removed: string[] = []
  const files = new Map<string,Buffer>()
  f.db.sourceFiles = {
    indexing:true,
    video: async (...ids: string[]) => { dna.push(ids) },
    frames: async (...ids: string[]) => { frames.push(ids) },
    removePrefix: async (prefix: string) => { removed.push(prefix); for (const key of [...files.keys()]) if (key.startsWith(prefix)) files.delete(key) },
    read: async (path: string) => files.get(path),
    readUrl: async (path: string) => 'signed:'+path,
    remove: async () => {}, put: async () => {}, index: async () => {},
  } as unknown as typeof f.db.sourceFiles
  const video = randomUUID()
  const path = '/v1/works/'+video+'/video'
  const save = (revision: number, sourceId?: string) => alice(path,'PUT',{revision,title:'Gift cards',brief:'Two friends talk.',
    shots:[{id:'a',seconds:3,visual:'A café table.',caption:'',voice:''}],...(sourceId ? {sourceId} : {})})
  /** The analysis finished: a video can attach the source. */
  const analysed = (sourceId: string) => {
    const row = f.rows.get(sourceId)!
    Object.assign(row,{videoReady:1,status:1})
    files.set(f.organizationId+'/sources/'+sourceId+'/video-dna.json',Buffer.from(JSON.stringify({taskId:row.jobId,dna:{summary:'Two friends.'}})))
  }
  return { f,alice,bob,dna,frames,removed,files,video,path,save,analysed }
}
const link = {kind:'video',authorized:true,url:'https://www.youtube.com/watch?v=i8Bl8cueEsk'}

test('a link is analysed to text only unless pictures are asked for',async () => {
  const { alice,dna,frames } = setup()
  const response = await alice('/sources','POST',link)
  assert.equal(response.status,202)
  assert.equal((await response.json()).frames,undefined)
  assert.equal(dna.length,1)
  assert.equal(frames.length,0)
})

test('pictures need an owner: the member’s own saved video',async () => {
  const { f,alice,bob,dna,frames,video,save } = setup()
  const size = f.rows.size
  for (const asked of [true,{ownerEntityName:'Video'},{ownerEntityName:'Book',ownerId:video},{ownerEntityName:'Video',ownerId:'not-an-id'}])
    assert.equal((await alice('/sources','POST',{...link,frames:asked})).status,400)
  assert.equal((await alice('/sources','POST',{...link,frames:{ownerEntityName:'Video',ownerId:video}})).status,404,'not saved yet')
  assert.ok((await save(0)).ok)
  assert.equal((await bob('/sources','POST',{...link,frames:{ownerEntityName:'Video',ownerId:video}})).status,404,'someone else’s video')
  assert.equal((await alice('/sources','POST',{kind:'content',authorized:true,title:'Notes',markdown:'x',frames:{ownerEntityName:'Video',ownerId:video}})).status,400)
  assert.equal(f.rows.size,size+1)
  assert.equal(dna.length+frames.length,0)
})

test('asking for pictures queues them for the video and lists them once made',async () => {
  const { f,alice,frames,files,video,path,save,analysed } = setup()
  assert.ok((await save(0)).ok)
  const response = await alice('/sources','POST',{...link,frames:{ownerEntityName:'Video',ownerId:video}})
  assert.equal(response.status,202)
  const body = await response.json()
  assert.deepEqual(body.frames,{status:'pending'})
  const [taskId,org,userId,sourceId,ownerId] = frames[0]!
  assert.deepEqual([org,userId,sourceId,ownerId],[f.organizationId,f.members[0].userId,body.source.id,video])
  assert.deepEqual((f.rows.get(video)!.referenceFrames as {taskId:string}).taskId,taskId)
  analysed(sourceId!)
  assert.ok((await save(1,sourceId)).ok)
  assert.equal((await (await alice(path+'/reference-frames')).json()).status,'pending')
  const folder = f.organizationId+'/videos/'+video+'/reference-frames/'+taskId+'/'
  files.set(folder+'frames.json',Buffer.from(JSON.stringify({taskId,sourceId,frames:[{file:'001.jpg',at:0},{file:'002.jpg',at:2.5},{file:'../x.jpg',at:1}]})))
  const ready = await (await alice(path+'/reference-frames')).json()
  assert.equal(ready.status,'ready')
  assert.deepEqual(ready.frames,[{at:0,url:'signed:'+folder+'001.jpg'},{at:2.5,url:'signed:'+folder+'002.jpg'}])
  // Reusing an analysed link still makes pictures for the video asking.
  const again = await alice('/sources','POST',{...link,reuse:1,frames:{ownerEntityName:'Video',ownerId:video}})
  assert.equal(again.status,200)
  assert.deepEqual((await again.json()).frames,{status:'pending'})
  assert.equal(frames.length,2)
  assert.equal((await (await alice(path+'/reference-frames')).json()).status,'pending','only the latest run counts')
})

test('a failed run says why',async () => {
  const { f,alice,frames,files,video,path,save } = setup()
  assert.ok((await save(0)).ok)
  await alice('/sources','POST',{...link,frames:{ownerEntityName:'Video',ownerId:video}})
  const [taskId,,,sourceId] = frames[0]!
  files.set(f.organizationId+'/videos/'+video+'/reference-frames/'+taskId+'/frames.json',Buffer.from(JSON.stringify({taskId,sourceId,error:'YouTube didn’t let the worker download this video.'})))
  assert.deepEqual(await (await alice(path+'/reference-frames')).json(),{status:'failed',sourceId,message:'YouTube didn’t let the worker download this video.'})
})

test('removing the reference or deleting the video deletes its pictures',async () => {
  const { f,alice,frames,removed,video,save,analysed } = setup()
  assert.ok((await save(0)).ok)
  const body = await (await alice('/sources','POST',{...link,frames:{ownerEntityName:'Video',ownerId:video}})).json()
  analysed(body.source.id)
  const folder = f.organizationId+'/videos/'+video+'/reference-frames/'
  assert.ok((await save(1,body.source.id)).ok)
  assert.deepEqual(removed,[],'attaching the reference keeps them')
  assert.ok((await save(2)).ok)
  assert.deepEqual(removed,[folder],'removing the reference deletes them')
  assert.equal(f.rows.get(video)!.referenceFrames,undefined)
  assert.equal(frames.length,1)
  assert.equal((await alice('/v1/works/'+video,'DELETE')).status,204)
  assert.deepEqual(removed,[folder,folder],'deleting the video deletes them')
})
