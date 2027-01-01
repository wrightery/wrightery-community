import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { assemble } from '@wrightery/api/video-worker'
import { videoOptions, validDirection, directionText, clipRequest, dimensions, renderIssue, usesFootage } from '../packages/api/dist/video-direction.js'

const model = 'tbc/mischief-2'
const shots = [1,-1].map((footage,i)=>({id:'s'+i, seconds:1, caption:i?'结尾':'Opening', voice:'',
  visual:'A blue sphere', motion:'Roll to a stop.', footage:footage as 1|-1}))

// Check each selection against the catalog, including combinations that should
// be refused. A saved choice alone must never be interpreted as a render.
test('all creative types, production modes, formats and sound choices have a predictable route',()=>{
  let valid=0, blocked=0
  for (const {value:type} of videoOptions.type)
    for (const {value:production} of videoOptions.production)
      for (const {value:format} of videoOptions.format)
        for (const {value:sound} of videoOptions.sound) {
          const direction={type,production,format,sound,videoModel:model}
          const key=JSON.stringify(direction)
          assert.ok(validDirection(direction),key)
          const issue=renderIssue(model,{direction,shots,revision:1,brief:'Test',title:'Test'})
          if (sound===4 && production!==0) { assert.match(issue??'',/AI Video/,key); blocked++; continue }
          const moving=production===0 || production===2
          if (moving && format===2) { assert.match(issue??'',/format/,key); blocked++; continue }
          assert.equal(issue,undefined,key)
          valid++
          const guide=directionText(direction)
          assert.ok(guide.length>10 && !guide.includes('undefined'),key)
          assert.deepEqual(shots.map((s,i)=>usesFootage(direction,s,i)),[moving,production===0],key)
          if (moving) {
            const request=clipRequest(model,shots[0],direction)
            assert.equal(request.aspect_ratio,['9:16','16:9','1:1'][format],key)
            assert.equal(request.duration,5,key)
            assert.equal(request.generate_audio,sound===4,key)
            assert.match(request.prompt,/Roll to a stop/,key)
          }
        }
  assert.equal(valid+blocked,videoOptions.type.length*4*3*5)
  assert.equal(valid,videoOptions.type.length*42)
})

// No model, network, credentials or queue. Rotate a silent test card, a moving
// input with known audio and an approved still across the real compositor.
test('each creative type produces a decodable file in the selected production mode', {
  skip:process.env.VIDEO_FFMPEG_TEST!=='1',timeout:240000
}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),'video-workflows-'))
  try {
    const run=(...args:string[])=>execFileSync('ffmpeg',['-v','error',...args],{cwd:dir,timeout:20000})
    run('-f','lavfi','-i','testsrc2=s=180x320:r=30:d=1.2','-f','lavfi','-i','sine=frequency=440:duration=1.2','-c:v','libx264','-c:a','aac','source.mp4')
    run('-i','source.mp4','-frames:v','1','-threads','1','frame.png')
    const source=await readFile(join(dir,'source.mp4')), bytes=await readFile(join(dir,'frame.png'))
    const slides={keyframe:()=>({bytes,type:'png' as const}),faces:new Map<string,string>()}
    for (const {value:type,label} of videoOptions.type) {
      const production=type%4, moving=production===0 || production===2
      const format=Math.floor(type/4)%(moving?2:3)
      const direction={type,production,format,sound:production===0?4:2,videoModel:model}
      const loads:number[]=[]
      const file=await assemble(shots,async index=>{loads.push(index);return source},t.signal,direction,undefined,undefined,undefined,slides)
      assert.deepEqual(loads,production===0?[0,1]:production===2?[0]:[],label)
      await writeFile(join(dir,'out.mp4'),file)
      const meta=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-of','json','out.mp4'],{cwd:dir,encoding:'utf8'}))
      const [v,a]=meta.streams
      assert.deepEqual([v.width,v.height],dimensions(direction),label)
      assert.deepEqual([v.codec_name,Number(v.nb_frames),a.codec_name],['h264',60,'aac'],label)
      assert.ok(Math.abs(Number(a.duration)-2)<.05,label)
      const pcm=run('-xerror','-i','out.mp4','-map','0:v','-f','null','-','-map','0:a','-ac','1','-ar','16000','-f','s16le','pipe:1')
      assert.ok(pcm.length>=62000,label)
      assert.equal(pcm.some(x=>x!==0),production===0,label)
      t.diagnostic(label+' / '+videoOptions.production[production].label+' / '+v.width+'x'+v.height+' / '+v.nb_frames+' frames')
    }
  } finally { await rm(dir,{recursive:true,force:true}) }
})
