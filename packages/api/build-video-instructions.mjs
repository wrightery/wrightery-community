import {readFileSync, writeFileSync, readdirSync, appendFileSync} from 'node:fs'

// Embed the editor's plain Markdown at build time so Next and the worker use
// identical text without depending on a runtime path or a Markdown loader.
const source = new URL('./prompts/video-instructions.md', import.meta.url)
const text = readFileSync(source, 'utf8').replace(/\r\n?/g, '\n').trim()
const dialogue = readFileSync(new URL('./prompts/video-dialogue.md', import.meta.url), 'utf8').replace(/\r\n?/g, '\n').trim()
if (!dialogue) throw new Error('Missing video dialogue instructions')
const editorial = readFileSync(new URL('./prompts/video-editorial.md', import.meta.url), 'utf8').replace(/\r\n?/g, '\n').trim()
if (!editorial) throw new Error('Missing video editorial instructions')
const limit = 2000
if (!text || text.length > limit) {
  throw new Error(`Expected 1–${limit} characters in ${source.pathname}, got ${text.length}. Edit the Markdown before rebuilding.`)
}
writeFileSync(new URL('./src/video-instructions.generated.ts', import.meta.url),
  '// Generated from prompts/ by pnpm build:api.\n' +
  `export const videoEditorialRules: string = ${JSON.stringify(editorial)}\n` +
  `export const videoDialogueRules: string = ${JSON.stringify(dialogue)}\n` +
  `export const instructionLimit = ${limit}\n` +
  `export const defaultVideoInstructions: string = ${JSON.stringify(text)}\n`)

// Each file owns one stable slash name. UI triggers and model instructions are separate.
const directory = new URL('./prompts/video-commands/', import.meta.url)
const videoCommands = readdirSync(directory).filter(name => name.endsWith('.md')).sort().map(file => {
  const name = file.slice(0,-3)
  const source = readFileSync(new URL(file,directory),'utf8').replace(/\r\n?/g,'\n').trim()
  const [intro,body] = source.split('\n## Phrases\n')
  const [heading,...detail] = intro.split('\n')
  const [aliases,instruction] = body?.split('\n## Instructions\n') ?? []
  const phrases = aliases?.trim().split('\n').map(line=>line.replace(/^- /,'').trim()).join('\n')
  const label=heading.slice(2).trim(), description=detail.join('\n').trim()
  if (!/^[a-z][a-z0-9-]{0,39}$/.test(name) || !heading.startsWith('# ') || !label || label.length>120 ||
    !description || description.length>1000 || !phrases || phrases.length>20000 ||
    (instruction!==undefined && (!instruction.trim() || instruction.length>2000))) throw Error('Invalid video command '+file)
  return {name,label,description,videoAction:instruction?'ai':'shortcut',prompts:{default:phrases,...(instruction?{Video:instruction.trim()}:{})}}
})
appendFileSync(new URL('./src/video-instructions.generated.ts',import.meta.url),
  'export const videoCommandDefaults = '+JSON.stringify(videoCommands,null,2)+' as const\n')
