import {test} from 'node:test'
import assert from 'node:assert/strict'
import {shotLook,spokenTurns,studioArt,studioTiming} from '../packages/api/dist/video-studio.js'
import {filmFrame,keyframeArt,slideFrame} from '../packages/api/dist/video-art.js'
import {castMembers} from '../packages/api/dist/video-cast.js'
import {keyframeAspect,keyframeFor,keyframeKey,keyframePrompt,keyframesOf,lookOf,makeKeyframe,peopleIn} from '../packages/api/dist/video-keyframes.js'

const first={id:'one',voice:'Can I',speaker:'Kim',presenter:1,seconds:3,caption:'',visual:'cup'}
const shots=[first,{...first,id:'two',voice:'use the card?'},{...first,id:'three',voice:'Yes!',speaker:'Zoe',presenter:2}]
const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==','base64')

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
 assert.ok(Math.abs(times[0]+times[1]-9)<1e-6)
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
 assert.ok(lines.every(([y])=>(y as number)>1640&&(y as number)<1800))
 assert.doesNotMatch(preview,/y="318"/)
})

test('a shot that moves fills the screen with its keyframe and the video\'s subtitles',()=>{
 const frame=filmFrame({shot:{...first,visual:'A café'},image:'data:image/jpeg;base64,QUJD',subtitle:'Can I use <the> card?'})
 assert.match(frame,/viewBox="0 0 1080 1920"/)
 assert.match(frame,/<image href="data:image\/jpeg;base64,QUJD" x="0" y="0" width="1080" height="1920"/)
 assert.match(frame,/Can I use &lt;the&gt; card\?/)
 assert.match(filmFrame({shot:{...first,visual:'A café'},format:1}),/Keyframe not made yet[\s\S]*A café/)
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

test('keyframes: one per distinct picture, people found by name, and a new key when the picture or a reference changes',()=>{
 const cast=[{key:'Adrian Vale',stamp:'sheet:1'},{key:'Rachel Stein',stamp:'photo:r'},{key:'Al',stamp:'photo:al'}]
 assert.deepEqual(peopleIn('Adrian holds the card while RACHEL STEIN listens',cast),['Adrian Vale','Rachel Stein'])
 assert.deepEqual(peopleIn('A tablet on the table',cast),[])
 assert.deepEqual(peopleIn('Alex waves',cast),[])
 const look=lookOf({type:1,mood:0,continuity:' Warm light '},{type:[{label:'Auto'},{label:'Explainer'}],mood:[{label:'Natural'}]},'Large figures.')
 assert.deepEqual(look,{type:'Explainer',mood:undefined,continuity:'Warm light',template:'Large figures.',language:undefined})
 // The chosen language is part of the look: text in the scene follows it, and changing it makes new keyframes.
 const english=lookOf({language:' English '},{})
 assert.equal(english.language,'English')
 assert.match(keyframePrompt({key:'k',visual:'A sign',people:[],aspect:0},english,false),/written in English\./)
 assert.notEqual(keyframeKey('m','A sign',english,[],0),keyframeKey('m','A sign',{},[],0))
 const rows=[{...first,visual:'Adrian holds the card'},{...first,id:'b',visual:'Adrian holds the card'},{...first,id:'c',visual:'A ledger page'}]
 const frames=keyframesOf(rows,{},'m',look,cast)
 assert.deepEqual(frames.map(f=>[f.visual,f.people,f.aspect]),[['Adrian holds the card',['Adrian Vale'],0],['A ledger page',[],0]])
 assert.equal(keyframeFor(rows[1],{},'m',look,cast),frames[0].key)
 assert.equal(keyframeAspect({production:1}),2)
 assert.equal(keyframeAspect({production:1,format:1}),2)
 assert.equal(keyframeAspect({format:1}),1)
 assert.notEqual(keyframeKey('m','Adrian holds the card',look,[{key:'Adrian Vale',stamp:'sheet:2'}],0),frames[0].key)
 assert.notEqual(keyframeKey('m','Adrian holds the card',{...look,mood:'Calm'},[cast[0]],0),frames[0].key)
 assert.equal(keyframeKey('m','Adrian holds the card',look,[cast[0]],0),frames[0].key)
 const prompt=keyframePrompt({key:'k',visual:'Adrian holds the card',people:['Adrian Vale'],aspect:0},look,true)
 assert.match(prompt,/Vertical 9:16/)
 assert.match(prompt,/Adrian Vale \(reference 1\)/)
 assert.match(prompt,/last reference is this video's first shot/)
 assert.match(prompt,/style and structure only; the content comes from the shot\): Large figures\./)
 assert.match(prompt,/Shot: Adrian holds the card/)
})

test('a keyframe comes from the photo model with its references, and a broken image is refused',async()=>{
 const sent:any[]=[]
 const send=(async(_:string,init:RequestInit)=>{
  sent.push(JSON.parse(String(init.body)))
  return Response.json({data:[{b64_json:sent.length===1?PNG.toString('base64'):'bm90IGFuIGltYWdl'}],usage:{cost:.044}})
 }) as typeof fetch
 const frame={key:'k',visual:'A café table',people:['Adrian Vale'],aspect:0}
 const made=await makeKeyframe('key','bytedance-seed/seedream-5-5',frame,{},[Buffer.from('ref')],false,AbortSignal.timeout(1000),send)
 assert.ok(made.bytes.equals(PNG))
 assert.equal(made.usd,.044)
 assert.deepEqual([sent[0].model,sent[0].aspect_ratio,sent[0].output_format],['bytedance-seed/seedream-5-5','9:16','png'])
 assert.equal(sent[0].input_references[0].image_url.url,'data:image/jpeg;base64,'+Buffer.from('ref').toString('base64'))
 await assert.rejects(makeKeyframe('key','bytedance-seed/seedream-5-5',frame,{},[],false,AbortSignal.timeout(1000),send),/no usable keyframe/)
 assert.equal(sent[1].input_references,undefined)
})

test('a chosen language decides every word the director writes, whatever the brief or chat uses',async()=>{
 const {directionText}=await import('../packages/api/dist/video-direction.js')
 const text=directionText({language:'English',shortForm:1,duration:2})
 assert.match(text,/Output language: English\. Write every spoken line, caption, headline and the continuity note in English, even when the brief, template, reference or conversation use another language\./)
 assert.match(text,/Translate a supplied script faithfully into English/)
 assert.match(text,/summary in the language the creator writes to you/)
 assert.match(directionText({}),/Use the language of the brief\./)
})
