import {test} from 'node:test'
import assert from 'node:assert/strict'
import {productionStyles,clipRequest,readyForStoryboard,validDirection,directionText,videoOptions} from '../packages/api/dist/video-direction.js'
import {presets,suggestedStyle,styleMenu} from '../packages/api/dist/video-looks.js'
import {readPlanning} from '../packages/api/dist/video-planning.js'

test('all 36 styles use stable saved types and the corresponding director instructions',()=>{
  assert.deepEqual(videoOptions.production.map(p=>productionStyles.filter(s=>s.production===p.value).length),[16,12,4,4])
  assert.equal(new Set(productionStyles.map(s=>s.id)).size,36)
  for(const s of productionStyles){
    const d={production:s.production,type:s.type}
    assert.ok(validDirection(d))
    assert.ok(s.description && directionText(d).length>100)
    assert.equal(suggestedStyle(productionStyles,s.type,s.production),s)
    assert.equal(suggestedStyle(productionStyles,s.type,(s.production+1)%4),undefined)
  }
  assert.ok(!validDirection({type:37}))
  assert.match(directionText({production:1,type:18}),/host asks one guest/)
  assert.match(directionText({production:1,type:19}),/at least three specialists/)
  assert.doesNotMatch(styleMenu(productionStyles,1),/Commercial/)
  assert.equal(suggestedStyle(productionStyles,'19'),undefined)
})
test('Case study keeps type 26 and the old preset key while teaching a general format',()=>{
  const style=suggestedStyle(productionStyles,26,1)!
  const template=presets.find(p=>p.id==='preset:checkup')!
  assert.equal(style.id,'checkup')
  assert.equal(style.label,'Case study')
  assert.equal(template.title,style.label)
  assert.equal(template.version,'2')
  assert.equal(template.body,style.description)
  assert.match(directionText({production:1,type:26}),/compare the before and after/)
  const menu=styleMenu(productionStyles,1)
  assert.match(menu,/26 Case study/)
  assert.doesNotMatch(menu+style.description,/stock|invest|analyst/i)
})

test('draft planning can use an unsaved mode and subtype without trusting arbitrary IDs',()=>{
  const base={revision:'1',brief:'A panel',duration:'',mode:'chat',onScreenText:'0',production:'1',videoType:'19'}
  const cut={revision:1,title:'Test',brief:'',shots:[]}
  assert.deepEqual(readPlanning(base,cut)?.draft?.style?.selection,{production:'1',type:'19'})
  assert.equal(readPlanning({...base,videoType:'99'},cut),undefined)
  assert.equal(readPlanning({...base,production:'5'},cut),undefined)
})

import {lookOf,bibleKey} from '../packages/api/dist/video-keyframes.js'
test('Others is a saved visual treatment on a supported mode, never a new renderer or a system command',()=>{
 const customStyle='Cobalt ink washes expand on each answer.'
 const d={customStyle,production:2,otherMode:1 as const}
 assert.ok(validDirection(d)&&readyForStoryboard(d))
 for(const bad of [{customStyle},{...d,type:29},{...d,production:4},{...d,customStyle:' '},{...d,customStyle:'x'.repeat(481)},{otherMode:1}])assert.ok(!validDirection(bad))
 for(const bad of [{},{production:0},{production:1,type:2},{production:1,type:19,sound:4},{production:0,type:1,format:2}])assert.ok(!readyForStoryboard(bad))
 assert.ok(readyForStoryboard({production:0,type:2}))
 assert.ok(readyForStoryboard({type:12,sound:4}))
 assert.doesNotMatch(directionText(d),/Cobalt ink/)
 assert.match(directionText(d),/cut.direction.customStyle/)
 const look=lookOf(d,videoOptions)
 assert.equal(look.type,customStyle)
 assert.notEqual(bibleKey(look,[]),bibleKey(lookOf({...d,customStyle:'Chalk'},videoOptions),[]))
 assert.match(clipRequest('test',{id:'1',seconds:3,visual:'Lake',caption:'',voice:''},d).prompt,/Cobalt ink/)
 const draft={mode:'chat',revision:'1',brief:'Lake',duration:'',onScreenText:'0',production:'2',videoType:'',customStyle}
 const cut={revision:1,title:'Lake',brief:'',shots:[]}
 assert.equal(readPlanning(draft,cut)?.draft?.style?.selection?.customStyle,customStyle)
 assert.equal(readPlanning({...draft,videoType:'29'},cut),undefined)
})
