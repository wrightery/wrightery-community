import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spokenTurns,studioTiming} from '../packages/api/dist/video-studio.js'
import {illustration} from '../packages/api/dist/video-art.js'

const first={id:'one',voice:'Can I',speaker:'Kim',presenter:1,seconds:3,caption:'',visual:'cup'}
const shots=[first,{...first,id:'two',voice:'use the card?'},{...first,id:'three',voice:'Yes!',speaker:'Zoe',presenter:2}]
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
})
test('studio artwork escapes text and only shows explicit dollar amounts',()=>{
 const art=illustration({...first,voice:'Four dollars on my gift card.',caption:'<image/>'},0,['<script/>','Zoe'],'A & B')
 assert.match(art,/\$4</)
 assert.match(art,/A &amp; B/)
 assert.doesNotMatch(art,/<image|<script/)
 const plain=illustration({...first,voice:'I have a gift card.'},0,['Kim','Zoe'],'Conversation')
 assert.doesNotMatch(plain,/\$4</)
})
test('spoken decimals fit the ledger, expiration uses the clock, and a headline preserves the full question',()=>{
 const art=illustration({...first,voice:'The report shows one point seven billion dollars.'},0,['Kim','Zoe'],'Conversation')
 assert.match(art,/\$1\.7B</)
 assert.match(illustration({...first,voice:'No expiration date.'},0,['Kim','Zoe'],'Talk'),/The timing/)
 assert.equal(spokenTurns([{...first,caption:'Card balance'},shots[1]],{production:1})[0].shot.voice,'Can I use the card?')
})
