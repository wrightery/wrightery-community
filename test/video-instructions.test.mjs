import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {test} from 'node:test'

test('building the editable default preserves Markdown and rejects empty or oversized drafts', async t => {
  const root=mkdtempSync(join(tmpdir(),'video-instructions-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  mkdirSync(join(root,'prompts'))
  mkdirSync(join(root,'prompts/video-commands'))
  writeFileSync(join(root,'prompts/video-editorial.md'),'Explain the evidence.')
  const dialogue='Only spoken words belong in voice.'
  writeFileSync(join(root,'prompts/video-dialogue.md'),dialogue)
  writeFileSync(join(root,'prompts/video-commands/sample.md'),'# Demo\n\nA test command.\n\n## Phrases\n\n- test the video\n\n## Instructions\n\nShow a diagram.')
  mkdirSync(join(root,'src'))
  const build=join(root,'build-video-instructions.mjs')
  copyFileSync(new URL('../packages/api/build-video-instructions.mjs',import.meta.url),build)
  const compile=text=>{
    writeFileSync(join(root,'prompts/video-instructions.md'),text)
    execFileSync(process.execPath,[build],{stdio:'pipe'})
  }
  for(const bad of [' \r\n ', 'x'.repeat(2001)]) assert.throws(()=>compile(bad),/Expected 1–2000 characters/)
  const text='A "quote" and `code`.\n\n第二段。'.padEnd(2000,'x')
  compile(text.replaceAll('\n','\r\n')+'\r\n')
  const generated=await import(pathToFileURL(join(root,'src/video-instructions.generated.ts')).href)
  assert.equal(generated.defaultVideoInstructions,text)
  assert.equal(generated.videoEditorialRules,'Explain the evidence.')
  assert.equal(generated.videoDialogueRules,dialogue)
  assert.equal(generated.instructionLimit,2000)
  assert.equal(generated.videoCommandDefaults[0].prompts.Video,'Show a diagram.')
})
