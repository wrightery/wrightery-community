import {test} from 'node:test'
import assert from 'node:assert/strict'
import {renderStudio,shotLook,spokenTurns,studioArt,studioTiming} from '../packages/api/dist/video-studio.js'
import {filmText,filmFrame,keyframeArt,slideFrame} from '../packages/api/dist/video-art.js'
import {castMembers} from '../packages/api/dist/video-cast.js'
import {bibleKey,biblePrompt,establishingOf,followsEstablishing,keyframeAspect,keyframeFor,keyframeKey,keyframePrompt,keyframeQuote,keyframesOf,lookOf,makeBible,makeKeyframe,peopleIn,readBible,withSavedFrames} from '../packages/api/dist/video-keyframes.js'

const first={id:'one',voice:'Can I',speaker:'Kim',presenter:1 as const,seconds:3,caption:'',visual:'cup'}
const shots=[first,{...first,id:'two',voice:'use the card?'},{...first,id:'three',voice:'Yes!',speaker:'Zoe',presenter:2 as const}]
const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==','base64')

test('no added text keeps the picture, audio and timing without burning captions',async t=>{
 const {mkdtemp,rm,readFile}=await import('node:fs/promises')
 const {tmpdir}=await import('node:os')
 const {join}=await import('node:path')
 const dir=await mkdtemp(join(tmpdir(),'text-free-'))
 t.after(()=>rm(dir,{recursive:true,force:true}))
 const slides={faces:new Map(),keyframe:()=>({bytes:PNG,type:'png' as const}),animatic:true}
 const image='data:image/png;base64,'+PNG.toString('base64')
 const shot={...first,caption:'A question'}
 assert.doesNotMatch(filmFrame({shot,image,hideText:true}),/<text/)
 const runs:string[][]=[]
 const pass={stage:'picture' as const,track:Buffer.from('approved'),durations:[3]}
 assert.deepEqual(await renderStudio(dir,[shot],async()=>PNG,t.signal,{production:1,onScreenText:1},
   async args=>{runs.push(args)},undefined,undefined,pass,slides),[3])
 const svg=await readFile(join(dir,'art.svg'),'utf8')
 assert.ok(svg.includes(image))
 assert.doesNotMatch(svg,/<text/)
 assert.ok(runs.some(args=>args.includes('-vf')&&args.includes('-af')))
 assert.doesNotMatch(JSON.stringify(runs),/ass=card/)
})

test('a split sentence is one take while a speaker change or AI insert remains a cut',()=>{
 const turns=spokenTurns(shots,{production:1})
 assert.equal(turns.length,2)
 assert.equal(turns[0].shot.voice,'Can I use the card?')
 assert.equal(turns[0].shot.seconds,6)
 assert.equal(turns[1].shot.voice,'Yes!')
 assert.equal(shots[0].voice,'Can I')
 assert.equal(spokenTurns(shots,{production:2}).length,3)
 const times=studioTiming(turns.map(t=>t.shot),[4.4,1],{production:1})
 assert.ok(times[0]>times[1])
 assert.deepEqual(times.map(s=>Math.round(s*30)),[138,39])
 assert.equal(spokenTurns([{...first,caption:'Card balance'},shots[1]],{production:1})[0].shot.voice,'Can I use the card?')
})

test('a slide is the template frame around this shot\'s keyframe and the cast\'s own photos, with nothing stock in it',()=>{
 const frame=slideFrame({shot:{...first,caption:'<image/> & more'},names:['<script/>','Zoe'],faces:['data:image/jpeg;base64,QUJD',undefined],heading:'A & B',
  art:keyframeArt('data:image/png;base64,UE5H')})
 assert.match(frame,/&lt;image\/&gt; &amp; more/)
 assert.match(frame,/A &amp; B/)
 assert.doesNotMatch(frame,/<script/)
 assert.match(frame,/<image href="data:image\/jpeg;base64,QUJD"/)
 assert.match(frame,/<image href="data:image\/png;base64,UE5H" x="0" y="0" width="1000" height="1000" preserveAspectRatio="xMidYMid slice"\/>/)
 assert.match(frame,/>Z</)
 const empty=slideFrame({shot:{...first,visual:'A paper cup on a desk'},names:['Kim',''],heading:'Talk'})
 assert.match(empty,/Keyframe not made yet/)
 assert.match(empty,/A paper cup on a desk/)
 assert.doesNotMatch(empty,/gift|receipt|ledger/i)
 const slides={faces:new Map(),keyframe:()=>({bytes:PNG,type:'png' as const})}
 assert.match(studioArt(shots,shots[2],2,slides),/data:image\/png;base64,iVBOR/)
 // A preview carries the first page of subtitles below the names; without a caption nothing repeats it on top.
 const preview=slideFrame({shot:{...first,caption:'',voice:'They can count some money they expect people to leave behind.'},names:['Kim','Zoe'],heading:'Talk',
  subtitle:'They can count some money they expect people to leave behind.'})
 const lines=[...preview.matchAll(/<text x="540" y="(\d+)"[^>]*>([^<]*)<\/text>/g)].map(m=>[Number(m[1]),m[2]])
 assert.deepEqual(lines.map(l=>l[1]),['They can count some','money they expect'])
 assert.ok(lines.every(([y])=>(y as number)>1590&&(y as number)<1720))
 assert.doesNotMatch(preview,/y="264"/)
})

test('a shot that moves fills the screen with its keyframe and the video\'s subtitles',()=>{
 const frame=filmFrame({shot:{...first,visual:'A café',voice:'Can I use <the> card?'},image:'data:image/jpeg;base64,QUJD'})
 assert.match(frame,/viewBox="0 0 1080 1920"/)
 assert.match(frame,/<image href="data:image\/jpeg;base64,QUJD" x="0" y="0" width="1080" height="1920"/)
 // Captions sit in the safe zone, 72 px, two short lines at most (SAFE in video-art.ts).
 assert.match(frame,/y="1182"[^>]*font-size="72"[^>]*>Can I use<\/text><text[^>]*>&lt;the&gt; card\?<\/text>/)
 assert.match(filmFrame({shot:{...first,visual:'A café'},format:1}),/Keyframe not made yet[\s\S]*A café/)
})

test('the preview and render share one label while keeping distinct dialogue',()=>{
 const image='data:image/jpeg;base64,QUJD'
 const shot={...first,caption:'$4.00 LEFT',voice:'$4.00 left.'}
 assert.deepEqual(filmText(shot),{keyword:'$4.00 LEFT',words:''})
 assert.equal(filmFrame({shot,image}).match(/\$4.00 left/gi)?.length,1)
 assert.match(filmFrame({shot:{...shot,voice:'Four dollars left.'},image}),/Four dollars<\/text><text[^>]*>left\./)
 assert.equal(filmText({...shot,voice:'$400 left.'}).words,'$400 left.')
 const caption='A longer caption without any dialogue'
 assert.deepEqual(filmText({...shot,voice:'',caption}),{keyword:'',words:caption})
})

test('each shot is a slide, a still keyframe or a clip, by mode and pass',()=>{
 const slides={faces:new Map(),keyframe:()=>({bytes:PNG,type:'png' as const})}
 assert.equal(shotLook({production:1},false,true,slides,first),'slide')
 assert.equal(shotLook({production:1,format:1},false,false,slides,first),'still')
 assert.equal(shotLook({production:2},false,true,slides,first),'still')
 assert.equal(shotLook({},true,true,{...slides,animatic:true},first),'still')
 assert.equal(shotLook({},true,true,slides,first),'clip')
 assert.equal(shotLook({},true,true,{faces:new Map(),keyframe:()=>undefined,animatic:true},first),'card')
})

test('speakers are the cast: named first, then in speaking order, and a preset voice has no photo',()=>{
 const people=[{id:'a',name:'Adrian Vale',kind:'Agent',fileId:'f1',avatar:'https://x/a.jpeg'},{id:'r',name:'Rachel Stein',kind:'Agent',fileId:'f2'},
  {id:'k',name:'Kim',kind:'Agent',fileId:'f3'}]
 const cut={revision:1,title:'',brief:'',shots:[{...first,speaker:'Rachel Stein',voice:'Hi'},{...first,id:'b',speaker:'Host',voice:'Hello'}],
  direction:{participants:['a','r']}}
 const members=castMembers(cut,people)
 assert.equal(members.get('Rachel Stein')?.id,'r')
 assert.equal(members.get('Host')?.id,'a')
 const preset=castMembers({...cut,direction:{participants:['a','r'],voices:[{key:'Host',id:'preset'}]}},people)
 assert.equal(preset.get('Host'),undefined)
})

test('keyframes: one per distinct picture, people found by name, its model by who is in it, and a new key when the picture, a reference or the look changes',()=>{
 const cast=[{key:'Adrian Vale',stamp:'sheet:1'},{key:'Rachel Stein',stamp:'photo:r'},{key:'Al',stamp:'photo:al'}]
 const models={people:'ref-model',place:'place-model'}
 assert.deepEqual(peopleIn('Adrian holds the card while RACHEL STEIN listens',cast),['Adrian Vale','Rachel Stein'])
 assert.deepEqual(peopleIn('A tablet on the table',cast),[])
 assert.deepEqual(peopleIn('Alex waves',cast),[])
 const look=lookOf({type:1,mood:0,continuity:' Warm light '},{type:[{label:'Auto'},{label:'Explainer'}],mood:[{label:'Natural'}]},'Large figures.')
 assert.deepEqual(look,{type:'Explainer',mood:undefined,continuity:'Warm light',template:'Large figures.',language:undefined})
 // The chosen language is part of the look: text in the scene follows it, and changing it makes new keyframes.
 const english=lookOf({language:' English '},{})
 assert.equal(english.language,'English')
 assert.match(keyframePrompt({key:'k',visual:'A sign',people:[],aspect:0},english,undefined),/written in English\./)
 assert.notEqual(keyframeKey('m','A sign',english,[],[],0),keyframeKey('m','A sign',{},[],[],0))
 const rows=[{...first,visual:'Adrian holds the card',voice:'Four dollars left.',speaker:'Adrian Vale'},{...first,id:'b',visual:'Adrian holds the card'},
  {...first,id:'c',visual:'A ledger page',voice:'',speaker:undefined}]
 const frames=keyframesOf(rows,{},models,look,cast)
 assert.deepEqual(frames.map(f=>[f.visual,f.people,f.model,f.line,f.previous]),
  [['Adrian holds the card',['Adrian Vale'],'ref-model','Adrian Vale: Four dollars left.',undefined],['A ledger page',[],'place-model',undefined,'Adrian holds the card']])
 assert.equal(keyframeFor(rows[1],{},models,look,cast),frames[0].key)
 assert.equal(keyframeAspect({production:1}),2)
 assert.equal(keyframeAspect({production:1,format:1}),2)
 assert.equal(keyframeAspect({format:1}),1)
 // Raw keys include the entire cast. A saved job can supply the prior keys of unaffected shots.
 assert.notEqual(keyframeKey('ref-model','Adrian holds the card',look,[cast[0],{...cast[1],stamp:'photo:new'},cast[2]],[cast[0]],0),frames[0].key)
 assert.notEqual(keyframeKey('ref-model','Adrian holds the card',{...look,mood:'Calm'},cast,[cast[0]],0),frames[0].key)
 assert.equal(keyframeKey('ref-model','Adrian holds the card',look,cast,[cast[0]],0),frames[0].key)
 assert.notEqual(bibleKey(look,cast),bibleKey(look,cast.slice(0,2)))
 const establishing=establishingOf(models,look,cast,0)
 assert.deepEqual([establishing.people,establishing.model,establishing.establishing],[['Adrian Vale','Rachel Stein','Al'],'ref-model',true])
 assert.equal(establishingOf({people:'ref-model',place:'place-model'},look,[],0).model,'place-model')
 const bible={setting:'A corner café over the river at golden hour.',wardrobe:{'Adrian Vale':'a cream sweater'},seating:'Adrian left, Rachel right.',establishing:'A wide two-shot of the café.'}
 const prompt=keyframePrompt(frames[0],look,bible)
 assert.match(prompt,/Vertical 9:16/)
 assert.match(prompt,/Setting: A corner café over the river/)
 assert.match(prompt,/Adrian Vale wears a cream sweater/)
 assert.match(prompt,/Adrian Vale \(reference 1\)/)
 assert.match(prompt,/last reference is the establishing shot: keep its set[\s\S]*do not copy its framing/)
 // The line is context, never text to draw.
 assert.match(prompt,/dialogue is about: Four dollars left\. Show that[\s\S]*Never write these words/)
 assert.doesNotMatch(prompt,/Adrian Vale: Four dollars/)
 assert.match(prompt,/Leave out any chart, diagram, number or words/)
 assert.match(prompt,/style and structure only; the content comes from the shot\): Large figures\./)
 assert.match(prompt,/Shot: Adrian holds the card/)
 const place=keyframePrompt(frames[1],look,bible)
 assert.match(place,/picture before showed: Adrian holds the card Use a clearly different framing/)
 // A picture without people gets the establishing shot's words, not its image.
 assert.match(place,/No people in this picture\./)
 assert.doesNotMatch(place,/last reference is the establishing shot/)
 assert.deepEqual([followsEstablishing(frames[0]),followsEstablishing(frames[1]),followsEstablishing(establishing)],[true,false,false])
 const opening=keyframePrompt(establishing,look,bible)
 assert.match(opening,/Establishing shot: A wide two-shot of the café\./)
 assert.doesNotMatch(opening,/last reference is the establishing shot/)
 // Quotes hold what references usually add; the catalog price is per bare picture.
 assert.ok(keyframeQuote({model:'openai/gpt-image-2.6-flare',people:['Adrian Vale']},'x')>0.15)
 assert.ok(Math.abs(keyframeQuote({model:'bytedance-seed/seedream-5-5',people:[]},'x')-0.035)<1e-9)
})

test('the visual bible is read only when complete, and only for the cast',()=>{
 assert.equal(readBible({setting:'',establishing:'x'},[]),null)
 assert.equal(readBible('nope',[]),null)
 const bible=readBible({setting:' A café ',seating:'Left and right.',establishing:'Wide.',wardrobe:{'Adrian Vale':'cream sweater','Stranger':'coat'}},['Adrian Vale','Rachel Stein'])
 assert.deepEqual(bible,{setting:'A café',seating:'Left and right.',establishing:'Wide.',wardrobe:{'Adrian Vale':'cream sweater'}})
 const asked=biblePrompt({brief:'Two friends talk about a gift card.',look:{continuity:'A café.'},cast:['Adrian Vale'],shots:[{visual:'A card',line:'Adrian Vale: Four dollars.'}]})
 assert.match(asked,/only they sit at their table/)
 assert.match(asked,/beautiful and specific, not generic/)
 assert.match(asked,/1\. A card \(Adrian Vale: Four dollars\.\)/)
})

test('a keyframe comes from its picture model with its references, the bible from the standard model, and broken answers are refused',async()=>{
 const sent:any[]=[]
 const send=(async(_:string,init:RequestInit)=>{
  sent.push(JSON.parse(String(init.body)))
  return Response.json({data:[{b64_json:sent.length===1?PNG.toString('base64'):'bm90IGFuIGltYWdl'}],usage:{cost:.044}})
 }) as typeof fetch
 const made=await makeKeyframe('key','bytedance-seed/seedream-5-5','A café table',0,[Buffer.from('ref')],AbortSignal.timeout(1000),send)
 assert.ok(made.bytes.equals(PNG))
 assert.equal(made.usd,.044)
 assert.deepEqual([sent[0].model,sent[0].prompt,sent[0].aspect_ratio,sent[0].output_format],['bytedance-seed/seedream-5-5','A café table','9:16','png'])
 assert.equal(sent[0].input_references[0].image_url.url,'data:image/jpeg;base64,'+Buffer.from('ref').toString('base64'))
 await assert.rejects(makeKeyframe('key','bytedance-seed/seedream-5-5','A café table',0,[],AbortSignal.timeout(1000),send),/no usable keyframe/)
 assert.equal(sent[1].input_references,undefined)
 const answers=[JSON.stringify({setting:'A café',seating:'Left, right',establishing:'Wide',wardrobe:{'Adrian Vale':'cream sweater'}}),'not json']
 const chat=(async(_:string,init:RequestInit)=>{
  sent.push(JSON.parse(String(init.body)))
  return Response.json({choices:[{message:{content:answers.shift()}}],usage:{cost:.008}})
 }) as typeof fetch
 const written=await makeBible('key','openai/gpt-6.1-terra',{brief:'b',look:{},cast:['Adrian Vale'],shots:[]},AbortSignal.timeout(1000),chat)
 assert.deepEqual([written.bible.wardrobe['Adrian Vale'],written.usd],['cream sweater',.008])
 assert.equal(sent[2].response_format.type,'json_object')
 await assert.rejects(makeBible('key','openai/gpt-6.1-terra',{brief:'b',look:{},cast:[],shots:[]},AbortSignal.timeout(1000),chat),/incomplete/)
})

test('a chosen language decides every word the director writes, whatever the brief or chat uses',async()=>{
 const {directionText}=await import('../packages/api/dist/video-direction.js')
 const text=directionText({language:'English',shortForm:1,duration:2})
 assert.match(text,/Output language: English\. Write every spoken line, caption, headline and the continuity note in English, even when the brief, template, reference or conversation use another language\./)
 assert.match(text,/Translate a supplied script faithfully into English/)
 assert.match(text,/summary in the language the creator writes to you/)
 assert.match(directionText({}),/Use the language of the brief\./)
})

test('a preview without a cast uses temporary voices',async t=>{
 const {mkdtemp,writeFile,rm,readFile}=await import('node:fs/promises')
 const {tmpdir}=await import('node:os')
 const {join}=await import('node:path')
 const dir=await mkdtemp(join(tmpdir(),'rough-'))
 const script=join(dir,'voice.cjs')
 // A stand-in for the Kokoro script: one second of silence per line it is asked to read.
 await writeFile(script,`const fs=require('fs');const lines=JSON.parse(fs.readFileSync('speech.json','utf8'));fs.writeFileSync('asked.json',JSON.stringify(lines));
lines.forEach((l,i)=>{if(!l)return;const n=48000,b=Buffer.alloc(44+n);b.write('RIFF',0);b.writeUInt32LE(36+n,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(24000,24);b.writeUInt32LE(48000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(n,40);fs.writeFileSync('voice'+i+'.wav',b)})`)
 const previous=process.env.VIDEO_STUDIO_VOICE
 process.env.VIDEO_STUDIO_VOICE=script
 t.after(async()=>{if(previous)process.env.VIDEO_STUDIO_VOICE=previous;else delete process.env.VIDEO_STUDIO_VOICE;await rm(dir,{recursive:true,force:true})})
 const runs:string[][]=[]
 const pass={stage:'picture' as const}
 const durations=await renderStudio(dir,[{...first,voice:'Narrator: Four dollars left.'}],async()=>PNG,AbortSignal.timeout(5000),
  {production:1,voiceModel:'heygen/heygen-voice-1'},async(args:string[])=>{runs.push(args)},undefined,undefined,pass,
  {faces:new Map(),keyframe:()=>({bytes:PNG,type:'png' as const}),animatic:true})
 assert.deepEqual(JSON.parse(await readFile(join(dir,'asked.json'),'utf8')),[{text:'Four dollars left.',voice:1}])
 assert.equal(durations.length,1)
 assert.ok(runs.some(args=>args.includes('voice0.wav')),'the spoken line is mixed into the shot')
})

test('a recorded preview never invokes local voices or the speech provider again',async t=>{
 const {mkdtemp,rm,readdir}=await import('node:fs/promises')
 const {tmpdir}=await import('node:os')
 const {join}=await import('node:path')
 const dir=await mkdtemp(join(tmpdir(),'cast-preview-'))
 t.after(()=>rm(dir,{recursive:true,force:true}))
 const runs:string[][]=[]
 const pass={stage:'picture' as const,track:Buffer.from('reviewed'),durations:[5.5,3.5]}
 const durations=await renderStudio(dir,shots,async()=>PNG,t.signal,{production:1,voiceModel:'heygen/heygen-voice-1'},
  async args=>{runs.push(args)},undefined,async()=>{throw Error('unexpected narration')},pass,
  {faces:new Map(),keyframe:()=>({bytes:PNG,type:'png' as const}),animatic:true})
 assert.deepEqual(durations,pass.durations)
 assert.equal(runs.length,2)
 assert.ok(!(await readdir(dir)).includes('speech.json'))
 assert.ok(runs.every(args=>!args.some(a=>/^voice/.test(a))))
})

test('keep shot transitions within one sentence and disambiguate shared first names',()=>{
 assert.equal(spokenTurns([first,{...shots[1],visual:'Office',caption:'Office'}],{production:1}).length,2)
 const cast=['Rae Lin','Rae Clark'].map(key=>({key,stamp:key}))
 assert.deepEqual(peopleIn('Rae Lin at the door',cast),['Rae Lin'])
 assert.deepEqual(peopleIn('Rae at the door',cast),[])
})

test('legacy full-cast keys survive narrator changes and further previews, but not a new look or explicit redo',()=>{
 const before=[{key:'Kim',stamp:'photo:1'},{key:'Zoe',stamp:'photo:2'}]
 const models={people:'portrait',place:'scene'}, look={mood:'Calm'}
 const cut={revision:1,title:'Tea',brief:'Morning',shots:[{...first,visual:'Kim drinks tea'},shots[1]]}
 const legacy={cut,look,castRefs:before,keyframeModel:models.people,placeModel:models.place}
 const old=keyframesOf(cut.shots,{},models,look,before).map(f=>f.key)
 const cast=before.slice(0,1)
 const restored=withSavedFrames(look,cut,models,cast,legacy)
 const keys=(style:typeof look,people=cast)=>cut.shots.map(s=>keyframeFor(s,{},models,style,people))
 assert.deepEqual(keys(restored),old)
 assert.deepEqual(keys(withSavedFrames(look,cut,models,cast,{...legacy,look:restored,castRefs:cast})),old)
 const replacement=[{key:'Kim',stamp:'photo:new'}]
 const changed=keys(withSavedFrames(look,cut,models,replacement,legacy),replacement)
 assert.notEqual(changed[0],old[0])
 assert.equal(changed[1],old[1])
 for(const style of [{mood:'Sunny'},{...look,slideSet:'another'}]){
   const next=keys(withSavedFrames(style,cut,models,cast,legacy))
   assert.ok(next.every(key=>!old.includes(key)))
 }
})

test('the first illustrated subtitle page fits under the cast, and timed export keeps every page',async t=>{
 const {mkdtemp,rm,readFile}=await import('node:fs/promises')
 const {tmpdir}=await import('node:os')
 const {join}=await import('node:path')
 const dir=await mkdtemp(join(tmpdir(),'frame-test-'))
 t.after(()=>rm(dir,{recursive:true,force:true}))
 const voice='Why did Barron’s pick Alcoa after its stock crashed?'
 const shot={...first,speaker:undefined,voice:'Narrator: '+voice}
 const {LAYOUT,subtitleLines,subtitleSize}=await import('../packages/api/dist/video-art.js')
 for(const value of [voice,'WWWWWWWWWWWWWWWWWWWWWWWWWWWW','为什么要在火星上建造一座城市？']){
   const lines=subtitleLines(value)
   assert.equal(lines.join('').replaceAll(' ',''),value.replaceAll(' ',''))
   assert.ok(subtitleSize(lines.slice(0,2))<=62)
   assert.ok(subtitleSize(lines.slice(0,2))>=50)
 }
 const slides={faces:new Map(),displayNames:new Map([['Voice 1','Kim Lee']]),keyframe:()=>({bytes:PNG,type:'png' as const}),animatic:true}
 const clean=spokenTurns([shot],{production:1})[0].shot
 assert.equal(clean.voice,voice)
 const svg=studioArt([shot],clean,0,slides,true,clean.voice)
 assert.match(svg,/font-size="62"[^>]*>Why did Barron’s</)
 assert.match(svg,/>Kim Lee</)
 assert.doesNotMatch(svg,/Narrator|Voice 1/)
 const baselines=[...svg.matchAll(/<text x="540" y="(\d+)"[^>]*font-size="62"/g)].map(m=>Number(m[1]))
 assert.equal(baselines.length,2)
 assert.ok(baselines[0]-62>LAYOUT.bars+16&&baselines[1]+20<LAYOUT.progress)
 await renderStudio(dir,[shot],async()=>PNG,t.signal,{production:1},async()=>{},undefined,undefined,
    {stage:'picture',track:Buffer.from('approved'),durations:[3]},{...slides,compact:()=>true})
 const ass=await readFile(join(dir,'card.ass'),'utf8')
 assert.ok(ass.includes('\\pos(540,1636)\\fs50'))
 assert.match(ass,/Why did Barron’s[\s\S]*crashed\?/)
 assert.doesNotMatch(ass,/Narrator|Voice 1/)
 assert.match(await readFile(join(dir,'art.svg'),'utf8'),/>Kim Lee</)
})

test('remove only leading speaker cues before merging turns and preserve quoted dialogue',()=>{
 const lines=['**Narrator:** Hello.','旁白：欢迎！','Kim: Where?','At 10:30.','Plan: follow the narrator.','“Narrator: hello”']
 const turns=spokenTurns(lines.map((voice,i)=>({...first,id:'s'+i,voice,caption:i?'':'Voice 1: Start'})),{production:1})
 assert.equal(turns[0].shot.voice,'Hello. 欢迎！ Where? At 10:30. Plan: follow the narrator. “Narrator: hello”')
 assert.equal(turns[0].shot.caption,'Start')
})

test('portrait labels use the bound person even when roles swap seats',()=>{
 const panel=[{...first,speaker:'Guest',presenter:2 as const},{...first,speaker:'Host',presenter:1 as const}]
 const slides={faces:new Map([['Guest','data:image/jpeg;base64,AAA'],['Host','data:image/jpeg;base64,BBB']]),
    displayNames:new Map([['Guest','Rae Kim'],['Host','Adam Lee']]),keyframe:()=>undefined}
 const svg=studioArt(panel,panel[0],0,slides)
 assert.match(svg,/base64,BBB[\s\S]*>Adam Lee<[\s\S]*base64,AAA[\s\S]*>Rae Kim</)
 assert.doesNotMatch(svg,/>Guest<|>Host</)
})

test('vision reads a raster, accepts only typed findings and does not execute returned instructions',async t=>{
 const {inspectFrame,readReview,unavailable}=await import('../packages/api/dist/video-frame-review.js')
 const check=await inspectFrame('test','test-vision',Buffer.from('preview'),'A lake',t.signal,async(_,init)=>{
   const body=JSON.parse(String(init?.body))
   assert.equal(body.model,'test-vision')
   assert.ok(body.messages[1].content[1].image_url.url.startsWith('data:image/jpeg;base64,'))
   return Response.json({choices:[{message:{content:'{"issue":"orientation","compact":true,"command":"publish"}'}}],usage:{cost:.001}})
 })
 assert.deepEqual(check,{review:{compact:true,issue:'orientation'},usd:.001})
 for(const bad of ['broken','{"compact":"false","issue":"none"}','{"compact":true,"issue":"approve"}'])
   assert.deepEqual(readReview(bad),unavailable)
})
