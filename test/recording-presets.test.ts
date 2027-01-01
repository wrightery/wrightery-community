import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {copyFile,mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {plan,validEdit} from '../packages/api/dist/recording-plan.js'
import {exportRecording} from '../packages/api/dist/recording-media.js'

// Fixed time codes isolate edit behaviour from differences between speech models.
// Supply a local MP4 with at least six seconds of picture and sound.
test('recording edits preserve corrections and export all four levels with aligned selectable captions', {
  skip:!process.env.VIDEO_PRESET_TEST_MP4,timeout:180000
},async t=>{
  const cues=[
    {start:0,end:1200,text:'First take.',kind:3},
    {start:1200,end:2500,text:'',kind:1},
    {start:2500,end:3500,text:'Second take.',kind:0},
    {start:3500,end:3900,text:'Um.',kind:2},
    {start:3900,end:6000,text:'Ending.',kind:0}
  ]
  for(const [mode,label] of ['Keep everything','Natural','Clean','Tight'].entries()){
    const dir=await mkdtemp(join(tmpdir(),'recording-preset-'))
    try{
      await copyFile(process.env.VIDEO_PRESET_TEST_MP4!,join(dir,'original'))
      const edit={revision:1,removed:[[],[1],[1,3],[0,1,3]][mode],captions:1 as const,corrections:{2:'Corrected 字幕.'}}
      assert.equal(validEdit(edit,cues),true)
      const {ms}=plan(cues,edit)
      assert.equal(ms,[6000,4700,4300,3100][mode])
      await exportRecording(dir,cues,edit,t.signal,async()=>{})
      const {streams:[v,a,sub]}=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-of','json','output.mp4'],{cwd:dir,encoding:'utf8'}))
      assert.deepEqual([v.codec_name,a.codec_name,sub.codec_name],['h264','aac','mov_text'])
      assert.ok(Math.abs(v.duration-a.duration)<.05 && Math.abs(v.duration-ms/1000)<.05)
      const srt=execFileSync('ffmpeg',['-v','error','-i','output.mp4','-map','0:s','-f','srt','pipe:1'],{cwd:dir,encoding:'utf8'})
      assert.ok(srt.includes('Corrected 字幕.'))
      assert.equal(srt.includes('Um.'),mode<2)
      assert.equal(srt.includes('First take.'),mode<3)
      t.diagnostic(label+' / '+ms+' ms / '+v.width+'x'+v.height)
    } finally {await rm(dir,{recursive:true,force:true})}
  }
})
