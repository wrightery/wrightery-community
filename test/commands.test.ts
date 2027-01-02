import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createApi, openOrganization } from '@wrightery/api'
import { client, fixture } from '@wrightery/api/testing'

const title = { entityType: 'Prompt', name: 'title', label: 'Write or improve the title', apply: 1, options: 3,
  workKinds: ['Article', 'Book'], next: ['outline'],
  prompts: { default: 'Suggest three titles.', Book: 'Suggest three book titles.', Post: '  ' } }

function team() {
  const f = fixture()
  const api = createApi(openOrganization(f.organizationId, f.db))
  const [alice, bob] = f.members.map(m => client(api, m.token))
  return { f, alice, bob, org: client(api, f.orgKey.token) }
}

test('commands: the organization reads them, their owner changes them, a name is one command', async () => {
  const { f, alice, bob, org } = team()
  const created = await alice('/v1/commands', 'POST', title)
  assert.equal(created.status, 201)
  const { command } = await created.json()
  assert.equal(command.name, 'title')
  assert.deepEqual(command.prompts, { default: 'Suggest three titles.', Book: 'Suggest three book titles.' })
  assert.equal(command.commandVersion, undefined)
  assert.equal(command.partitionKey, undefined)
  const row = f.rows.get(command.id)!
  assert.equal(row.commandVersion, 1)
  assert.equal(row.entityName, 'Command')
  assert.equal(row.ownedBy, f.members[0].userId)

  const path = '/v1/commands/' + command.id
  // Every member reads it, by itself, in the list and by id.
  assert.equal((await (await bob(path)).json()).command.label, title.label)
  // `editable` says who may change it: its owner only (owner, 2026-12-26).
  assert.equal((await (await bob(path)).json()).command.editable, -1)
  assert.equal((await (await alice(path)).json()).command.editable, 1)
  const listed = await (await bob('/v1/commands')).json()
  assert.deepEqual(listed.commands.map((c: { id: string }) => c.id), [command.id])
  assert.equal(listed.next, null)
  assert.equal((await (await org(`/v1/commands?ids=${command.id}`)).json()).commands.length, 1)
  assert.equal((await (await bob('/v1/commands?q=improve')).json()).commands.length, 1)
  assert.equal((await (await bob('/v1/commands?q=draft')).json()).commands.length, 0)
  assert.equal((await (await bob('/v1/commands?kinds=WebApi')).json()).commands.length, 0)
  assert.equal((await bob('/v1/commands?kinds=Nope')).status, 400)

  // Only its owner changes or deletes it.
  assert.equal((await bob(path, 'PUT', title)).status, 403)
  assert.equal((await bob(path, 'DELETE')).status, 403)
  assert.equal((await alice('/v1/commands', 'POST', title)).status, 409)
  const draft = await (await bob('/v1/commands', 'POST', { ...title, name: 'draft', label: 'Write a first draft', apply: 2 })).json()
  assert.equal((await bob('/v1/commands/' + draft.command.id, 'PUT', title)).status, 409)

  // A save replaces every field; the owner and the first writer stay.
  const saved = await (await alice(path, 'PUT', { entityType: 'Prompt', name: 'title', label: 'Titles', apply: 1,
    prompts: { default: 'Ten titles.' } })).json()
  assert.equal(saved.command.label, 'Titles')
  assert.equal(saved.command.options, undefined)
  assert.equal(saved.command.workKinds, undefined)
  assert.equal(saved.command.createdBy, f.members[0].userId)

  // Being the organization's owner gives no right over another member's command (owner, 2026-12-26).
  f.rows.get(f.organizationId)!.ownedBy = f.members[0].userId
  assert.equal((await alice('/v1/commands/' + draft.command.id, 'PUT', title)).status, 403)
  assert.equal((await alice('/v1/commands/' + draft.command.id, 'DELETE')).status, 403)
  assert.equal((await (await alice('/v1/commands/' + draft.command.id)).json()).command.editable, -1)
  assert.equal((await bob('/v1/commands/' + draft.command.id, 'DELETE')).status, 204)
  assert.equal((await alice(path, 'DELETE')).status, 204)
  assert.equal((await alice(path)).status, 404)
})

test('commands: bodies follow the kind, the codes and the references', async () => {
  const { alice } = team()
  const options = await (await alice('/v1/commands/options')).json()
  assert.deepEqual(options.kinds, ['Prompt', 'WebApi', 'Database', 'SendEmail'])
  assert.deepEqual(options.workKinds, ['Article', 'Book', 'Post', 'Audio', 'Report', 'Video'])
  assert.equal(options.applyActions[1].label, 'Title')
  assert.ok(options.parameterKinds.length)

  for (const bad of [
    { ...title, name: 'Title' }, { ...title, name: '1title' }, { ...title, name: 'a'.repeat(41) },
    { ...title, apply: 99 }, { ...title, options: 13 }, { ...title, prompts: {} }, { ...title, prompts: { Unknown: 'x' } },
    { ...title, workKinds: ['Unknown'] }, { ...title, capabilityId: '00000000-0000-4000-8000-000000000000' },
    { ...title, entityType: 'Nope' }, { ...title, label: undefined }, { ...title, extra: 1 },
    { entityType: 'WebApi', name: 'quote', label: 'Get a quote' },
  ]) assert.equal((await alice('/v1/commands', 'POST', bad)).status, 400, JSON.stringify(bad))

  // A command runs or uses only this organization's records, a capability of its own kind.
  const missingId = '00000000-0000-4000-8000-000000000001'
  assert.equal((await alice('/v1/commands', 'POST', { ...title, capabilityIds: [missingId] })).status, 400)
  const web = await (await alice('/v1/capabilities', 'POST', { entityType: 'WebApi', name: 'Quotes', authPlacement: 0,
    uri: 'https://api.example.com/q', httpMethod: 'GET' })).json()
  const quote = { entityType: 'WebApi', name: 'quote', label: 'Get a quote', capabilityId: web.capability.id,
    instruction: 'Ask for the symbol.' }
  assert.equal((await alice('/v1/commands', 'POST', { ...quote, entityType: 'Database' })).status, 400)
  const made = await alice('/v1/commands', 'POST', quote)
  assert.equal(made.status, 201)
  assert.equal((await made.json()).command.capabilityId, web.capability.id)
  assert.equal((await alice('/v1/commands', 'POST', { ...title, capabilityIds: [web.capability.id] })).status, 201)
})

test('commands: a member adds only the capabilities and contexts they reach', async () => {
  const { f, alice, bob } = team()
  const web = await (await alice('/v1/capabilities', 'POST', { entityType: 'WebApi', name: 'Quotes', authPlacement: 0,
    uri: 'https://api.example.com/q', httpMethod: 'GET' })).json()
  const quote = { entityType: 'WebApi', name: 'quote', label: 'Get a quote', capabilityId: web.capability.id }
  // Alice's capability is hers: Bob can't run it or lend it to a command.
  assert.deepEqual(await (await bob('/v1/commands', 'POST', quote)).json(), { error: 'invalid-reference' })
  assert.equal((await bob('/v1/commands', 'POST', { ...title, capabilityIds: [web.capability.id] })).status, 400)
  const made = await (await alice('/v1/commands', 'POST', { ...title, capabilityIds: [web.capability.id] })).json()
  // A reference already there stays when its command is saved again; a manager reaches every member's.
  assert.equal((await alice('/v1/commands/' + made.command.id, 'PUT', { ...title, label: 'Titles', capabilityIds: [web.capability.id] })).status, 200)
  f.rows.get(f.organizationId)!.ownedBy = f.members[1].userId
  assert.equal((await bob('/v1/commands', 'POST', quote)).status, 201)
})

test('video defaults are read-only until an administrator customizes one, and delete restores Markdown', async () => {
  const {f,alice,bob}=team()
  f.rows.get(f.organizationId)!.ownedBy=f.members[0].userId
  const path='/v1/commands'
  const catalog=async()=> (await (await alice(path+'/video')).json()).commands
  const list=await catalog()
  assert.equal(new Set(list.map((c:{name:string})=>c.name)).size,list.length)
  const get=async()=> (await catalog()).find((c:{name:string})=>c.name==='decide-video-mode')
  const original=await get()
  assert.equal(original.videoDefault,1)
  assert.equal(original.editable,1)
  assert.equal((await (await alice(path)).json()).commands.length,0)
  assert.deepEqual((await (await alice(path+'/'+original.id)).json()).command,original)
  const input={entityType:'Prompt',name:original.name,label:'Pick a mode',apply:0,workKinds:['Video'],prompts:{default:'choose the look',Video:'Prefer a diagram for abstract topics.'}}
  assert.equal((await bob(path,'POST',input)).status,403)
  assert.equal((await alice(path,'POST',{...input,prompts:{default:'no instruction'}})).status,400)
  const saved=await alice(path,'POST',input)
  assert.equal(saved.status,201)
  const {command}=await saved.json()
  assert.equal(command.videoAction,'ai')
  assert.deepEqual((await get()).prompts,input.prompts)
  assert.equal((await alice(path+'/'+command.id,'PUT',{...input,label:'Changed'})).status,200)
  assert.equal((await get()).label,'Changed')
  assert.equal((await bob(path+'/'+command.id,'DELETE')).status,403)
  assert.equal((await alice(path+'/'+command.id,'DELETE')).status,204)
  assert.deepEqual(await get(),original)
})
