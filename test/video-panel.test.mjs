import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {assemble} from '@wrightery/api/video-worker'

// Run inside the worker image with its FFmpeg filters. No provider, queue or storage is involved.
test('the panel preview and final MP4 both contain the reviewed seven-speaker track byte for byte',{
  skip:process.env.VIDEO_FFMPEG_TEST!=='1',timeout:90000
},async t=>{
  const order=[4,6,2,5,0,3,1,4,0]
  const shots=order.map((n,i)=>({speaker:'Guest '+n,id:'s'+i,presenter:1,seconds:1,
    voice:'Turn '+i+'.',visual:'Panel',caption:'Guest '+n}))
  const direction={production:1,voiceModel:'heygen/heygen-voice-1'}
  const load=async()=>{throw Error('unexpected footage')}
  const read=async shot=>{
    // Distinguish speakers with a short noise burst at a different offset in each turn.
    const bytes=Buffer.alloc(42000)
    const start=Number(shot.speaker.slice(6))*2300
    for(let i=start;i<start+4200;i++)bytes.writeInt16LE((i*19283)%8192-4096,i*2)
    return {bytes,rate:24000}
  }
  const pass={stage:'voice'}
  const track=await assemble(shots,load,t.signal,direction,undefined,read,pass)
  const audio=input=>execFileSync('ffmpeg',['-v','error','-i','pipe:0','-vn','-c:a','copy','-f','adts','pipe:1'],{input})
  const original=audio(track)
  assert.equal(pass.durations.length,order.length)
  assert.ok(original.length>12000)
  for(const stage of ['picture','final']){
    const mp4=await assemble(shots,load,t.signal,direction,undefined,undefined,{stage,track,durations:pass.durations})
    assert.ok(original.equals(audio(mp4)),stage+' used a different recording')
  }
})
