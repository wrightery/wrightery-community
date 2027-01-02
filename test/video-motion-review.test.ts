import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {motionFinding,unchecked,inspectMotion,sampleMotion} from '../packages/api/dist/video-motion-review.js'

test('motion checks accept only bounded sample numbers and fixed issue names',()=>{
  for(const raw of ['no','{}','{"issue":"none","sample":6}','{"issue":"none","sample":0.5}','{"issue":"script","sample":1}'])
    assert.deepEqual(motionFinding(raw),unchecked)
  assert.deepEqual(motionFinding('{"issue":"anatomy","sample":4,"secret":"discard"}'),{issue:'anatomy',sample:4})
})

test('worker samples five separate motion frames and caps review cost',{skip:process.env.VIDEO_FFMPEG_TEST!=='1'},async t=>{
  const clip=execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=180x320:r=24:d=4','-c:v','libx264','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'])
  let calls=0
  const result=await inspectMotion('test','fixture',clip,4,'brief',t.signal,async(_,opts)=>{
    calls++
    const images=JSON.parse(String(opts?.body)).messages[1].content.slice(1).map((s:any)=>s.image_url.url)
    assert.equal(new Set(images).size,5)
    assert.ok(images.every((url:string)=>url.startsWith('data:image/jpeg;base64,/9j/')))
    return Response.json({choices:[{message:{content:'{"issue":"continuity","sample":2}'}}],usage:{cost:1}})
  })
  assert.equal(calls,1)
  assert.deepEqual(result,{review:{issue:'continuity',sample:2},usd:.005})
  await assert.rejects(sampleMotion(Buffer.from('broken'),4,t.signal))
  await assert.rejects(sampleMotion(clip,15,t.signal))
})
