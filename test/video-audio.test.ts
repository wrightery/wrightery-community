import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {checkMix,measureSpeech,prepareSpeech,speechFilters,speechRate} from '../packages/api/dist/video-audio.js'
import {assemble} from '../packages/api/dist/video-worker.js'
import {commercialType,sceneMode,clipRequest,directionText,validDirection,videoOptions,usesFootage} from '../packages/api/dist/video-direction.js'
import {spokenTurns,studioTiming} from '../packages/api/dist/video-studio.js'
import {biblePrompt,establishingOf,followsEstablishing,keyframeFor,keyframePrompt,keyframesOf,lookOf} from '../packages/api/dist/video-keyframes.js'
import {renderAssets} from '../packages/api/dist/videos.js'

const rows=['Adrian','Rachel','Kim'].map((speaker,i)=>({speaker,id:'s'+i,visual:'Cup '+i,voice:'Line '+i+'.',caption:'',seconds:2}))
function line(amplitude:number,length=1){
  const bytes=Buffer.alloc(Math.round(speechRate*length)*2)
  for(let i=0;i<bytes.length/2;i++){
    const t=i/speechRate
    const wave=Math.sin(1100*t+40*Math.sin(12*t))*(.65+.35*Math.sin(24*t))
    bytes.writeInt16LE(Math.round(amplitude*wave),2*i)
  }
  return bytes
}

test('short takes use active speech, keep natural speed and reject bad levels, truncation or extreme fitting',()=>{
  const a=line(12000),pad=Buffer.alloc(24000)
  const prepared=prepareSpeech(Buffer.concat([pad,a,pad]),1)
  assert.equal(prepared.gain,prepareSpeech(a,1).gain)
  assert.ok(prepared.seconds>1&&prepared.seconds<1.2)
  assert.throws(()=>prepareSpeech(pad,2),/Shot 2/)
  assert.doesNotMatch(speechFilters(1,3,.1,3,1),/atempo|loudnorm/)
  assert.match(speechFilters(1,3,.1,3,1,true),/adelay=1900/)
  assert.throws(()=>speechFilters(2,1,.1,0,2),/Shot 2 needs more time/)
  const turns=spokenTurns(rows,{})
  assert.throws(()=>checkMix(Buffer.concat([a,line(600),a]),[1,1,1],turns),/shot 2/)
  assert.throws(()=>checkMix(Buffer.concat([a,a,a]),[1,1,1.3],turns),/durations/)
  checkMix(Buffer.concat([a,pad,a]),[1,.5,1],turns.map((t,i)=>i===1?{...t,shot:{...t.shot,voice:''}}:t))
})

test('the encoded dialogue stays even across a 20 dB input change, including a silent hold',async t=>{
  const pass:{stage:'voice';durations?:number[]}={stage:'voice'}
  const shots=[...rows,{...rows[0],id:'hold',voice:'',seconds:1}]
  const track=await assemble(shots,async()=>assert.fail('no footage'),t.signal,{type:commercialType,voiceModel:'heygen/heygen-voice-1'},undefined,
    async s=>({bytes:line([18000,1800,7000][Number(s.id[1])],.8),rate:speechRate}),pass)
  assert.deepEqual(pass.durations,[2,2,2,1])
  const pcm=execFileSync('ffmpeg',['-v','error','-i','pipe:0','-ar',String(speechRate),'-ac','1','-f','s16le','pipe:1'],{input:track})
  const levels=rows.map((_,i)=>measureSpeech(pcm.subarray(i*4*speechRate,(i+1)*4*speechRate)).level)
  assert.ok(Math.max(...levels)-Math.min(...levels)<2,JSON.stringify(levels))
  assert.ok(measureSpeech(pcm.subarray(12*speechRate)).level < -60)
})

test('full-frame stills retime to speech without buying clips, commercial edits stay locked',()=>{
  const d={production:sceneMode}
  assert.ok(validDirection(d))
  assert.equal(usesFootage(d,{...rows[0],footage:1},0),false)
  assert.deepEqual(renderAssets('unused',{title:'',brief:'',revision:1,direction:d,shots:rows}),['','',''])
  const durations=studioTiming(rows,[.7,2,1.6],d)
  assert.ok(durations[0]<durations[1])
  assert.deepEqual(durations.map(s=>Math.round(s*30)),[27,66,57])
  assert.deepEqual(studioTiming(rows,[.7,2,1.6],{...d,type:commercialType}),[2,2,2])
  assert.match(directionText(d),/full-frame still/)
  assert.doesNotMatch(biblePrompt({brief:'Market to train',look:lookOf(d,videoOptions),cast:[],shots:[]}),/their table/)
})

test('commercials anchor even object inserts to one product reference and never prompt the clip to revoice the cast',()=>{
  const d={type:commercialType,voiceModel:'heygen/heygen-voice-1'}
  const models={people:'reference',place:'place'}, refs=[{key:'Adrian',stamp:'a'}]
  const look=lookOf(d,videoOptions)
  const anchor=establishingOf(models,look,refs,0)
  assert.deepEqual(anchor.people,[])
  assert.match(biblePrompt({brief:'A cup',look,cast:['Adrian'],shots:rows}),/neutral product reference/)
  const frames=keyframesOf(rows,d,models,look,refs)
  assert.equal(frames.length,3)
  assert.equal(frames[0].model,models.people)
  assert.equal(keyframeFor(rows[0],d,models,look,refs),frames[0].key)
  assert.ok(followsEstablishing(frames[0]))
  assert.match(keyframePrompt(frames[0],look,undefined),/last reference defines the product/)
  const request=clipRequest('tbc/mischief-2',rows[0],d)
  assert.equal(request.generate_audio,false)
  assert.match(request.prompt,/within 2 seconds/)
  assert.doesNotMatch(request.prompt,/Line 0/)
})

test('recording sets the cuts, including moving backgrounds, with no padded wait or mid-phrase delay',()=>{
 const shots=[{...rows[0],voice:'How much?'},{...rows[1],voice:'We have'}, {...rows[1],voice:'four dollars.'}]
 for(const d of [{production:1},{production:2},{production:3},{}]){
   const times=studioTiming(shots,[1.12,1.03,1.37],d)
   assert.deepEqual(times.map(s=>Math.round(s*30)),[39,31,50])
   assert.deepEqual(studioTiming(shots.map(s=>({...s,seconds:5})),[1.12,1.03,1.37],d),times)
 }
 assert.throws(()=>studioTiming([shots[0]],[5.1],{}),/moving clip/)
 assert.deepEqual(studioTiming(shots,[1.12,1.03,1.37],{sound:4}),[2,2,2])
})

test('the scene audio survives native export, even with no spoken words',async t=>{
 const d={sound:4,type:commercialType}
 const s={...rows[0],voice:'',seconds:1}
 const req=clipRequest('tbc/mischief-2',s,d)
 assert.ok(req.generate_audio)
 assert.doesNotMatch(req.prompt,/Silent scene/)
 const ff=(args:string[],input?:Buffer)=>execFileSync('ffmpeg',['-v','error',...args],{input,maxBuffer:4*1024*1024})
 const src=ff(['-f','lavfi','-i','color=red:s=180x320:d=1','-f','lavfi','-i','sine=frequency=357:duration=1','-c:v','libx264','-c:a','aac','-movflags','frag_keyframe+empty_moov','-f','mp4','-'])
 const out=await assemble([s],async()=>src,t.signal,d,undefined,undefined,{stage:'final'})
 const pcm=ff(['-i','pipe:0','-ar','24000','-ac','1','-f','s16le','-'],out)
 assert.ok(measureSpeech(pcm).level>-30)
 assert.ok(Math.abs(pcm.length-48000)<2048,String(pcm.length))
 const silent=ff(['-i','pipe:0','-an','-c:v','copy','-movflags','frag_keyframe+empty_moov','-f','mp4','-'],src)
 await assert.rejects(assemble([s],async()=>silent,t.signal,d,undefined,undefined,{stage:'final'}),/synchronized sound/)
})

test('continuous commercial keeps its full thirty-second sound and image timeline',async t=>{
 const d={sound:4,type:commercialType,videoModel:'bytedance/seedance-2.6'}
 const s={...rows[0],seconds:30,visual:'A dark city',motion:'Lights come on.',voice:'',caption:''}
 const ff=(args:string[],input?:Buffer)=>execFileSync('ffmpeg',['-v','error',...args],{input,maxBuffer:8*1024*1024})
 const src=ff(['-f','lavfi','-i','color=blue:s=180x320:d=30','-f','lavfi','-i','sine=frequency=357:duration=30','-c:v','libx264','-c:a','aac','-movflags','frag_keyframe+empty_moov','-f','mp4','-'])
 const out=await assemble([s],async()=>src,t.signal,d,undefined,undefined,{stage:'final'})
 const pcm=ff(['-i','pipe:0','-ar','24000','-ac','1','-f','s16le','-'],out)
 assert.ok(Math.abs(pcm.length-30*48000)<2048)
 assert.ok(measureSpeech(pcm.subarray(-48000)).level>-30)
 const video=ff(['-i','pipe:0','-map','0:v','-vf','scale=2:2','-pix_fmt','gray','-f','rawvideo','-'],out)
 assert.equal(video.length,900*4)
})
