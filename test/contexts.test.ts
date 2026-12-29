import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createApi, openOrganization } from '@wrightery/api'
import { client, fixture, remoteFixture } from '@wrightery/api/testing'

type Call = ReturnType<typeof client>
const symbol = { name: 'symbol', required: 1, kind: 0 }
const sandboxId = randomUUID()
const bodies: Record<string, Record<string, unknown>> = {
  Database: { entityType: 'Database', name: 'Orders', engine: 2, authPlacement: 5, databaseName: 'shop', tableName: 'orders',
    uri: 'mongodb+srv://reader:hunter2@cluster.example.net/db', recordSchema: '{"id": "string"}',
    query: '{"symbol": {{symbol}}}', parameters: [symbol] },
  MCP: { entityType: 'MCP', name: 'Docs server', uri: 'https://mcp.example.com/sse', authPlacement: 1, apiKey: 'mcp_secret_1',
    output: 2 },
  API: { entityType: 'API', name: 'Quotes', uri: 'https://api.example.com/v1/{symbol}?apikey=zzz', authPlacement: 3,
    authParameterName: 'apikey', apiKey: 'api_secret_1', httpMethod: 'GET', parameters: [symbol], cacheLevel: 2,
    cacheMinutes: 30, cacheRefreshAt: { time: '09:30', timeZone: 'America/New_York' }, postprocessJS: 'output = result',
    output: 1, referenceUrl: 'https://docs.example.com/quotes' },
  JavaScript: { entityType: 'JavaScript', name: 'Script', script: 'return args.symbol', allowedHosts: ['API.example.com', '*.example.org'],
    parameters: [symbol], cacheLevel: 0, postprocessPrompt: 'Make it JSON.', postprocessSchema: '{"type":"object"}',
    postprocessModel: '@default:fast' },
  FileStorage: { entityType: 'FileStorage', name: 'Reports', engine: 0, parameters: [symbol],
    platformStorage: { keyTemplate: 'research/report-{symbol}.md', maxChars: 5000 } },
  Sandbox: { entityType: 'Sandbox', name: 'Social', sandboxId, capability: 'social-search', apiKey: 'sandbox_secret_1',
    parameters: [symbol], cacheLevel: 3 },
  Library: { entityType: 'Library', name: 'Research shelf' },
  Anthology: { entityType: 'Anthology', name: 'Collected essays', description: 'In reading order.' },
  Text: { entityType: 'Text', name: 'House style', content: 'Write plainly.', tagline: 'How we write' },
  Prompt: { entityType: 'Prompt', name: 'Summarize', instruction: 'Summarize the news about {{symbol}}.', webSearch: 1,
    webSearchOptions: { service: 'exa', resultsPerSearch: 5, depth: 1, category: 0, publishedWithinHours: '{hours}',
      excludeDomains: ['example.com'], pageContent: 1, charsPerResult: 2000 }, defaultModel: '@default:fast',
    plannedSearches: [{ query: 'news about {symbol}', resultsPerSearch: 3, category: 1 }], maxToolRounds: 3, outputFormat: 1,
    outputSchema: '{"type":"object"}', parameters: [symbol, { name: 'hours', required: -1, kind: 1, default: '24' }] },
  Memory: { entityType: 'Memory', name: 'People', instruction: 'Remember preferences.', subjectScope: 1,
    memoryModel: 'anthropic/claude-haiku-5.5', recallTranscript: 1, allowAgentWrite: -1, retentionMax: 500 },
}
const SECRETS = ['hunter2', 'mcp_secret_1', 'api_secret_1', 'zzz', 'sandbox_secret_1']

function setup(app?: string) {
  const f = fixture()
  const api = createApi(openOrganization(f.organizationId, f.db, app ? () => app : undefined))
  const [alice, bob] = f.members.map(m => client(api, m.token))
  const own = (id: string, ownedBy: string, url = 'https://llm-8080.on.boat.dev') => f.rows.set(id, { id,
    organizationId: f.organizationId, partitionKey: f.organizationId, entityName: 'Sandbox', ownedBy, url, createdAt: '2026-01-01' })
  own(sandboxId, f.members[0].userId)
  const put = (row: Record<string, unknown>) => {
    const id = (row.id as string) ?? randomUUID()
    f.rows.set(id, { id, organizationId: f.organizationId, partitionKey: f.organizationId, _etag: 'x', ...row })
    return id
  }
  return { f, api, alice, bob, own, put, manage: (userId?: string) => { f.rows.get(f.organizationId)!.ownedBy = userId } }
}
async function make(who: Call, body: Record<string, unknown>) {
  const response = await who('/v1/contexts', 'POST', body)
  const out = await response.json()
  assert.equal(response.status, 201, JSON.stringify(out))
  return out.context
}
const status = async (who: Call, path: string, method = 'GET', body?: unknown) => (await who(path, method, body)).status

test('contexts: each kind is created, read and saved with its codes', async () => {
  const { f, alice } = setup()
  for (const [kind, body] of Object.entries(bodies)) {
    const context = await make(alice, body)
    const path = '/v1/contexts/' + context.id
    const row = f.rows.get(context.id)!
    assert.equal(row.contextVersion, 1)
    assert.equal(row.configVersion, 1)
    assert.equal(row.ownedBy, f.members[0].userId)
    assert.equal(row.entityName, 'Context')
    assert.ok(!SECRETS.some(s => JSON.stringify(row).includes(s)), kind)
    assert.equal(context.entityType, kind)
    for (const hidden of ['partitionKey', 'solutionId', 'contextVersion', 'uriEncrypted', 'apiKeyEncrypted', 'apiKey'])
      assert.equal(context[hidden], undefined, kind + ' ' + hidden)
    assert.deepEqual(await (await alice(path)).json(), { context })
    // The same record saved again changes nothing that shapes a result.
    const saved = await (await alice(path, 'PUT', body)).json()
    assert.equal(saved.context.configVersion, 1, kind)
    assert.equal(saved.context.createdBy, f.members[0].userId)
  }
  const js = await make(alice, bodies.JavaScript)
  assert.deepEqual(js.allowedHosts, ['api.example.com', '*.example.org'])
  const db = await make(alice, { entityType: 'Database', engine: 0, parameters: [symbol], platformDatabase: { entityName: 'Stock',
    matches: [{ parameter: 'symbol', field: 'symbol', normalize: [0, 1, 2] }], fields: ['name', 'price'], maxResults: 5 } })
  assert.equal(db.platformDatabase.matches[0].normalize.join(), '0,1,2')
  await make(alice, { entityType: 'Database', engine: 0, parameters: [symbol], platformDatabase: { entityName: 'Data',
    matches: [{ parameter: 'symbol', field: 'code' }], fixedFilters: [{ field: 'entityType', value: 'Sector' }, { field: 'year', value: 2026 }] } })
  await make(alice, { entityType: 'FileStorage', engine: 3, authPlacement: 0, uri: 'https://acct.blob.core.windows.net/c?sig=abc' })
  await make(alice, { entityType: 'Text' })
  await make(alice, { entityType: 'API', authPlacement: 0, parameters: [{ name: 'day', required: 1, kind: 3, default: '@today-1' }] })
})

test('contexts: bodies refuse words, booleans, empty values, unknown fields and fields of other kinds', async () => {
  const { alice } = setup()
  const { API: api, Text: text, Prompt: prompt, Memory: memory, JavaScript: js, MCP: mcp, Database: db } = bodies
  const stock = { entityType: 'Database', engine: 0, parameters: [symbol],
    platformDatabase: { entityName: 'Stock', matches: [{ parameter: 'symbol', field: 'symbol' }] } }
  const files = { entityType: 'FileStorage', engine: 0, parameters: [symbol], platformStorage: { keyTemplate: 'research/{symbol}.md' } }
  const match = (m: Record<string, unknown>) => ({ ...stock, platformDatabase: { ...stock.platformDatabase, matches: [m] } })
  const template = (keyTemplate: string) => ({ ...files, platformStorage: { keyTemplate } })
  assert.equal(await status(alice, '/v1/contexts', 'POST', stock), 201)
  assert.equal(await status(alice, '/v1/contexts', 'POST', files), 201)
  for (const bad of [
    {}, { entityType: 'Article' }, { entityType: 'Video' }, { entityType: 'File' }, { entityType: 'Desk' }, { entityType: 'MCP' },
    { entityType: 'Database', engine: 1 }, { ...api, authPlacement: 'bearer' }, { ...api, httpMethod: 'PUT' }, { ...api, httpMethod: 'get' },
    { ...api, output: 'rawData' }, { ...api, useCallerKey: true }, { ...memory, recallTranscript: true }, { ...memory, subjectScope: 'user' },
    { ...prompt, webSearch: 'auto' }, { ...prompt, outputFormat: 'json' }, { ...api, cacheLevel: '2' }, { ...db, engine: 'MongoDB' },
    { ...api, parameters: [{ ...symbol, required: true }] }, { ...api, parameters: [{ ...symbol, kind: 'string' }] },
    { ...api, parameters: [symbol, { ...symbol, required: -1 }] }, { ...api, parameters: [{ ...symbol, name: 'responsePage' }] },
    { ...api, parameters: [{ name: 'day', required: 1, kind: 3, default: 'yesterday' }] }, { ...api, parameters: [] },
    { ...text, name: '' }, { ...text, name: ' ' }, { ...text, content: '' }, { ...js, allowedHosts: [] }, { ...prompt, plannedSearches: [] },
    { ...prompt, webSearchOptions: {} }, { ...text, name: 'x'.repeat(161) }, { ...text, description: 'x'.repeat(4001) },
    { ...text, organizationId: randomUUID() }, { ...text, configVersion: 2 }, { ...text, contextVersion: 1 }, { ...text, memoryCount: 1 },
    { ...text, fromId: randomUUID() }, { ...text, cacheFlushedAt: '2026-01-01' }, { ...text, ownedBy: randomUUID() },
    { ...api, script: 'x' }, { ...text, apiKey: 'k' }, { ...text, cacheLevel: 0 }, { ...mcp, parameters: [symbol] },
    { ...db, platformDatabase: stock.platformDatabase }, { ...stock, authPlacement: 0 }, { ...stock, query: '{}' }, { ...files, uri: 'x' },
    { entityType: 'FileStorage', engine: 1, authPlacement: 0, parameters: [symbol] }, { ...memory, cacheLevel: 0 }, { ...js, postprocessJS: 'x' },
    { ...text, referenceUrl: 'javascript:alert(1)' }, { ...prompt, defaultModel: 'openai/unknown' },
    { ...prompt, defaultModel: '@default:imagePlace' }, { ...memory, memoryModel: 'exa' }, { ...prompt, outputSchema: 'not json' },
    { ...prompt, outputSchema: '[1]' }, { ...prompt, maxToolRounds: 9 }, { ...memory, retentionMax: 0 }, { ...api, cacheMinutes: 1.5 },
    { ...api, cacheRefreshAt: { time: '25:00', timeZone: 'UTC' } }, { ...api, cacheRefreshAt: { time: '09:00', timeZone: 'Mars/Base' } },
    { ...api, cacheRefreshAt: { time: '09:00' } }, { ...js, allowedHosts: ['http://x.com'] }, { ...js, allowedHosts: ['a.com', 'A.com'] },
    { ...bodies.Sandbox, capability: 'Social Search' }, { ...bodies.Sandbox, sandboxId: 'llm' }, { ...bodies.Sandbox, uri: 'x' },
    { ...prompt, webSearchOptions: { service: 'nope' } }, { ...prompt, webSearchOptions: { publishedWithinHours: '{nope}' } },
    { ...prompt, webSearchOptions: { excludeDomains: ['https://x.com'] } }, { ...prompt, webSearchOptions: { depth: 'high' } },
    { ...prompt, plannedSearches: [{ query: 'ab' }] }, { ...prompt, plannedSearches: Array(7).fill({ query: 'news today' }) },
    { ...prompt, contextIds: [] }, { ...prompt, contextIds: ['not-an-id'] },
    match({ parameter: 'other', field: 'symbol' }), match({ parameter: 'symbol', field: 'partitionKey' }),
    match({ parameter: 'symbol', field: 'apiKeyEncrypted' }), match({ parameter: 'symbol', field: '_etag' }),
    match({ parameter: 'symbol', field: 'symbol', normalize: ['trim'] }), match({ parameter: 'symbol', field: 'symbol', normalize: [0, 0] }),
    { ...stock, platformDatabase: { ...stock.platformDatabase, entityName: 'Data' } },
    { ...stock, platformDatabase: { ...stock.platformDatabase, entityName: 'User' } },
    { ...stock, platformDatabase: { ...stock.platformDatabase, maxResults: 51 } }, { ...stock, platformDatabase: { entityName: 'Stock' } },
    template('sources/{symbol}.md'), template('../x.md'), template('/research/x.md'), template('{symbol}/x.md'),
    template('research/{other}.md'), template('research/{symbol.md'),
    { ...files, parameters: [{ ...symbol, required: -1 }] },
  ]) assert.equal(await status(alice, '/v1/contexts', 'POST', bad), 400, JSON.stringify(bad))
})

test('contexts: secrets are sealed, masked and revealed only through the shared route', async () => {
  const { f, alice, bob, api } = setup()
  const context = await make(alice, bodies.API)
  const path = '/v1/contexts/' + context.id
  assert.equal(context.uri, 'https://api.example.com/v1/{symbol}?apikey=****')
  assert.equal(context.hasApiKey, 1)
  const reveal = (who: Call, recordId: unknown) => who('/v1/me/secrets/context', 'POST', { recordId })
  assert.deepEqual(await (await reveal(alice, context.id)).json(), { apiKey: 'api_secret_1' })
  assert.equal((await reveal(bob, context.id)).status, 404)
  assert.equal((await reveal(alice, 'nope')).status, 404)
  assert.equal((await reveal(alice, randomUUID())).status, 404)
  assert.equal((await reveal(client(api, f.orgKey.token), context.id)).status, 404)
  assert.equal(await status(alice, '/v1/me/secrets/context', 'POST', { recordId: context.id, x: 1 }), 400)
  assert.equal(await status(alice, '/v1/me/secrets/context'), 405)
  assert.equal(await status(alice, path + '/secret'), 404)
  const text = await make(alice, bodies.Text)
  assert.equal(text.hasApiKey, -1)
  assert.equal((await reveal(alice, text.id)).status, 404)

  // A masked address sent back keeps the stored one; a changed masked address is refused.
  const stored = f.rows.get(context.id)!.uriEncrypted
  const { apiKey: _, ...rest } = bodies.API
  assert.equal(await status(alice, path, 'PUT', { ...rest, uri: context.uri }), 200)
  assert.deepEqual(f.rows.get(context.id)!.uriEncrypted, stored)
  assert.equal(f.rows.get(context.id)!.configVersion, 1)
  const masked = await (await alice(path, 'PUT', { ...rest, uri: context.uri.replace('v1', 'v2') })).json()
  assert.equal(masked.error, 'masked-uri')
  assert.deepEqual(await (await reveal(alice, context.id)).json(), { apiKey: 'api_secret_1' })
  const cleared = await (await alice(path, 'PUT', { ...rest, uri: null, apiKey: null })).json()
  assert.equal(cleared.context.uri, undefined)
  assert.equal(cleared.context.hasApiKey, -1)
  // A kind without a connection removes the secrets.
  const mcp = await make(alice, bodies.MCP)
  const moved = await (await alice('/v1/contexts/' + mcp.id, 'PUT', bodies.Text)).json()
  assert.equal(moved.context.hasApiKey, -1)
  assert.ok(!('uriEncrypted' in f.rows.get(mcp.id)!) && !('apiKeyEncrypted' in f.rows.get(mcp.id)!))
  const sandbox = await make(alice, bodies.Sandbox)
  assert.deepEqual(await (await reveal(alice, sandbox.id)).json(), { apiKey: 'sandbox_secret_1' })
  assert.ok(!JSON.stringify([...f.rows.values()]).includes('sandbox_secret_1'))

  // The caller's own key: this installation's social path, Bearer, no stored key, no shared cache.
  const caller = { entityType: 'API', useCallerKey: 1, authPlacement: 1, uri: 'http://localhost/api/v1/social/search?q={q}' }
  const own = await make(alice, caller)
  assert.equal(own.hasApiKey, -1)
  assert.equal(await status(alice, '/v1/contexts', 'POST', { ...caller, cacheLevel: 3 }), 201)
  for (const bad of [{ ...caller, apiKey: 'k' }, { ...caller, authPlacement: 2 }, { ...caller, cacheLevel: 1 }, { ...caller, cacheLevel: 2 },
    { ...caller, uri: 'https://evil.example.com/api/v1/social/search' }, { ...caller, uri: 'http://localhost/api/v1/me/secrets/context' },
    { ...caller, uri: 'http://localhost/api/v1/social/../me' }, { ...caller, uri: 'http://user:pw@localhost/api/v1/social/x' }])
    assert.equal(await status(alice, '/v1/contexts', 'POST', bad), 400, JSON.stringify(bad))
  const keyed = await make(alice, { entityType: 'API', authPlacement: 1, apiKey: 'old_key', uri: caller.uri })
  const switched = await (await alice('/v1/contexts/' + keyed.id, 'PUT', caller)).json()
  assert.equal(switched.context.hasApiKey, -1)
  assert.ok(!('apiKeyEncrypted' in f.rows.get(keyed.id)!))
})

test('contexts: the owner, the organization owner and Admins read a context, only its owner changes it; other apps, organizations and designs never', async () => {
  const { f, alice, bob, manage, put } = setup()
  const context = await make(alice, bodies.Memory)
  const path = '/v1/contexts/' + context.id
  for (const [method, suffix] of [['GET', ''], ['PUT', ''], ['DELETE', ''], ['POST', '/clone'], ['GET', '/agents'], ['GET', '/memory'],
    ['POST', '/memory']] as const)
    assert.equal(await status(bob, path + suffix, method, method === 'PUT' ? bodies.Memory : method === 'POST' ? { content: 'x' } : undefined),
      404, method + suffix)
  assert.deepEqual((await (await bob('/v1/contexts')).json()).contexts, [])
  assert.deepEqual((await (await bob('/v1/contexts?ids=' + context.id)).json()).contexts, [])
  manage(f.members[1].userId)
  assert.equal(await status(bob, path), 200)
  assert.equal((await (await bob('/v1/contexts')).json()).contexts.length, 1)
  // The organization's owner reads it, uses it (a clone is their own), and never changes it (owner, 2026-12-26).
  assert.equal((await (await bob(path)).json()).context.editable, -1)
  assert.equal((await (await alice(path)).json()).context.editable, 1)
  assert.equal(await status(bob, path + '/memory'), 200)
  for (const [method, suffix] of [['PUT', ''], ['DELETE', ''], ['POST', '/memory']] as const)
    assert.equal(await status(bob, path + suffix, method, method === 'PUT' ? { ...bodies.Memory, name: 'Renamed' } : method === 'POST' ? { content: 'x' } : undefined),
      403, method + suffix)
  // Cloning is a use, never refused as forbidden; a Memory just can't be cloned.
  assert.equal((await (await bob(path + '/clone', 'POST', {})).json()).error, 'not-clonable')
  assert.equal(f.rows.get(context.id)!.name, bodies.Memory.name)
  manage(undefined)
  assert.equal(await status(bob, path), 404)
  // An Admin by role.
  const role = put({ entityName: 'Role', name: 'Admin' })
  f.rows.get(f.members[1].userId)!.roleIds = [role]
  assert.equal(await status(bob, path), 200)
  f.rows.get(f.members[1].userId)!.roleIds = []

  const row = f.rows.get(context.id)!
  for (const change of [{ contextVersion: undefined }, { contextVersion: 2 }, { solutionId: 'other-app' }, { entityName: 'Capability' },
    { organizationId: randomUUID() }, { partitionKey: randomUUID() }, { entityType: 'Article' }, { entityType: 'File' }]) {
    f.rows.set(context.id, { ...row, ...change })
    assert.equal(await status(alice, path), 404, JSON.stringify(change))
    assert.deepEqual((await (await alice('/v1/contexts')).json()).contexts, [], JSON.stringify(change))
  }
  f.rows.set(context.id, row)
  assert.equal(await status(alice, '/v1/contexts/not-an-id'), 404)
  assert.equal(await status(alice, path + '?raw=1'), 400)
  assert.equal(await status(alice, '/v1/contexts?raw=1'), 400)
  assert.equal(await status(alice, path, 'PATCH', {}), 405)

  // An application sees only the contexts made through it.
  const pennkin = client(createApi(openOrganization(f.organizationId, f.db, () => 'pennkin')), f.members[0].token)
  const theirs = await make(pennkin, bodies.Text)
  assert.equal(f.rows.get(theirs.id)!.solutionId, 'pennkin')
  assert.equal(await status(alice, '/v1/contexts/' + theirs.id), 404)
  assert.equal(await status(pennkin, path), 404)
  assert.deepEqual((await (await pennkin('/v1/contexts')).json()).contexts.map((c: { id: string }) => c.id), [theirs.id])
  // Another organization's partition is never read.
  const other = setup()
  const elsewhere = await make(other.alice, bodies.Text)
  assert.equal(await status(alice, '/v1/contexts/' + elsewhere.id), 404)
})

test('contexts: works, files, videos, desks and rows of the old design are never listed or changed', async () => {
  const { f, alice, put } = setup()
  const me = f.members[0].userId
  const mine = { createdBy: me, ownedBy: me, updatedAt: '2026-12-01T00:00:00.000Z', createdAt: '2026-12-01T00:00:00.000Z' }
  const ids = [
    put({ entityName: 'Context', entityType: 'Article', draftVersion: 1, name: 'Draft', ...mine }),
    put({ entityName: 'Context', entityType: 'Book', draftVersion: 1, name: 'Book', ...mine }),
    put({ entityName: 'Context', entityType: 'Video', draftVersion: 1, name: 'Video', ...mine }),
    put({ entityName: 'Context', entityType: 'File', name: 'File', ...mine }),
    put({ entityName: 'Context', entityType: 'Desk', contextVersion: 1, name: 'Desk', ...mine }),
    put({ entityName: 'Context', entityType: 'Text', name: 'Old text', authPlacement: 'none', ...mine }),
    put({ entityName: 'Text', entityType: 'Text', name: 'Oldest', ...mine }),
  ]
  const listed = await (await alice('/v1/contexts')).json()
  assert.deepEqual(listed, { contexts: [], next: null })
  assert.deepEqual((await (await alice('/v1/contexts?ids=' + ids.join(','))).json()).contexts, [])
  assert.equal(await status(alice, '/v1/contexts?kinds=Article'), 400)
  for (const id of ids) {
    const before = structuredClone(f.rows.get(id))
    for (const method of ['GET', 'PUT', 'DELETE'])
      assert.equal(await status(alice, '/v1/contexts/' + id, method, method === 'PUT' ? bodies.Text : undefined), 404)
    assert.equal(await status(alice, '/v1/contexts/' + id + '/clone', 'POST'), 404)
    assert.deepEqual(f.rows.get(id), before)
  }
})

test('contexts: references must be reachable records of an allowed kind, and stored ones survive a teammate’s save', async () => {
  const { f, alice, bob, manage, put } = setup()
  const [me, them] = f.members.map(m => m.userId)
  const text = await make(alice, bodies.Text)
  const db = await make(alice, bodies.Database)
  const bobText = await make(bob, bodies.Text)
  const pennkinText = await make(client(createApi(openOrganization(f.organizationId, f.db, () => 'pennkin')), f.members[0].token),
    bodies.Text)
  const prompt = { entityType: 'Prompt', instruction: 'Answer.' }
  const ok = await make(alice, { ...prompt, instructionContextIds: [text.id], contextIds: [db.id] })
  assert.deepEqual(ok.instructionContextIds, [text.id])
  const refused = async (body: Record<string, unknown>, field: string, path = '/v1/contexts', method = 'POST') => {
    const response = await alice(path, method, body)
    assert.equal(response.status, 400, JSON.stringify(body))
    assert.deepEqual(await response.json(), { error: 'invalid-reference', field })
  }
  await refused({ ...prompt, instructionContextIds: [db.id] }, 'instructionContextIds')
  await refused({ ...prompt, contextIds: [text.id] }, 'contextIds')
  await refused({ ...prompt, instructionContextIds: [bobText.id] }, 'instructionContextIds')
  await refused({ ...prompt, instructionContextIds: [pennkinText.id] }, 'instructionContextIds')
  await refused({ ...prompt, contextIds: [randomUUID()] }, 'contextIds')
  assert.equal(await status(alice, '/v1/contexts', 'POST', { ...prompt, instructionContextIds: [text.id, text.id] }), 400)
  assert.equal(await status(alice, '/v1/contexts', 'POST', { ...prompt, contextIds: Array.from({ length: 51 }, randomUUID) }), 400)
  await refused({ ...prompt, contextIds: [ok.id] }, 'contextIds', '/v1/contexts/' + ok.id, 'PUT')

  // A Library lists the member's own works and the library's sources; an Anthology only works.
  const work = (entityType: string, createdBy = me) => put({ entityName: 'Context', entityType, draftVersion: 1, createdBy, ownedBy: createdBy })
  const article = work('Article'), book = work('Book'), video = work('Video'), theirs = work('Article', them)
  const source = put({ entityName: 'Source', sourceVersion: 1, entityType: 'PDF', status: 1, createdBy: them, title: 'Report' })
  const uploading = put({ entityName: 'Source', sourceVersion: 1, entityType: 'PDF', status: 2, createdBy: them, title: 'Half' })
  const library = await make(alice, { entityType: 'Library', memberIds: [article, source, book, video] })
  assert.deepEqual(library.memberIds, [article, source, book, video])
  await make(alice, { entityType: 'Anthology', memberIds: [video, article] })
  const lookup = '/v1/contexts/references'
  const ids = [source, article, theirs, uploading, book, video, text.id]
  const resolved = await (await alice(lookup + '?ids=' + ids.join(','))).json()
  assert.deepEqual(resolved.contexts.map((r: { id: string }) => r.id), [source, article, book, video])
  assert.deepEqual(resolved.contexts[0], { id: source, name: 'Report', entityType: 'File' })
  for (const id of ids) Object.assign(f.rows.get(id)!, { updatedAt: '2026-12-20', description: 'Test search' })
  const search = await (await alice(lookup + '?kinds=File,Article&q=search&limit=1')).json()
  assert.ok(search.next)
  const next = await (await alice(lookup + '?kinds=File,Article&q=search&limit=1&after=' + encodeURIComponent(search.next))).json()
  assert.deepEqual([...search.contexts, ...next.contexts].map(r => r.id).sort(), [article,source].sort())
  const other = client(createApi(openOrganization(f.organizationId, f.db, () => 'other')), f.members[0].token)
  assert.deepEqual((await (await other(lookup + '?ids=' + ids.join(','))).json()).contexts, [])
  assert.equal((await alice(lookup + '?kinds=Prompt')).status, 400)
  await refused({ entityType: 'Anthology', memberIds: [source] }, 'memberIds')
  await refused({ entityType: 'Library', memberIds: [theirs] }, 'memberIds')
  await refused({ entityType: 'Library', memberIds: [uploading] }, 'memberIds')
  await refused({ entityType: 'Library', memberIds: [text.id] }, 'memberIds')

  // Bob, while he owns the organization, adds Alice's text to his own Prompt; afterwards he can still save it with
  // that text but not add another of hers. Alice, as the organization's owner, never changes Bob's Prompt.
  const bobs = await make(bob, prompt)
  const withText = { ...prompt, instructionContextIds: [text.id] }
  manage(me)
  assert.equal(await status(alice, '/v1/contexts/' + bobs.id, 'PUT', withText), 403)
  manage(them)
  assert.equal(await status(bob, '/v1/contexts/' + bobs.id, 'PUT', withText), 200)
  manage(undefined)
  assert.equal(await status(bob, '/v1/contexts/' + bobs.id, 'PUT', { ...withText, name: 'Bob’s prompt' }), 200)
  const another = await make(alice, bodies.Text)
  assert.equal(await status(bob, '/v1/contexts/' + bobs.id, 'PUT', { ...prompt, instructionContextIds: [text.id, another.id] }), 400)
  // A deleted reference is kept and skipped.
  assert.equal(await status(alice, '/v1/contexts/' + text.id, 'DELETE'), 204)
  assert.equal(await status(bob, '/v1/contexts/' + bobs.id, 'PUT', withText), 200)

  // A Sandbox uses the saving member's own sandbox, checked when set or changed.
  const bobsSandbox = randomUUID()
  const s = setup()
  s.own(bobsSandbox, s.f.members[1].userId)
  s.own(randomUUID(), s.f.members[0].userId, 'https://example.com')
  assert.equal((await (await s.alice('/v1/contexts', 'POST', { ...bodies.Sandbox, sandboxId: bobsSandbox })).json()).error, 'unknown-sandbox')
  assert.equal(await status(s.alice, '/v1/contexts', 'POST', { ...bodies.Sandbox, sandboxId: randomUUID() }), 400)
  const sandbox = await make(s.alice, bodies.Sandbox)
  // The organization's owner never changes it (owner, 2026-12-26); its owner keeps it and can't point it elsewhere.
  s.manage(s.f.members[1].userId)
  assert.equal(await status(s.bob, '/v1/contexts/' + sandbox.id, 'PUT', { ...bodies.Sandbox, name: 'Kept' }), 403)
  s.manage(undefined)
  assert.equal(await status(s.alice, '/v1/contexts/' + sandbox.id, 'PUT', { ...bodies.Sandbox, name: 'Kept' }), 200)
  assert.equal(await status(s.alice, '/v1/contexts/' + sandbox.id, 'PUT', { ...bodies.Sandbox, sandboxId: randomUUID() }), 400)
})

test('contexts: a clone copies settings, secrets, references and saved queries for the caller', async () => {
  const { f, alice, bob, manage } = setup()
  const text = await make(alice, bodies.Text)
  const api = await make(alice, { ...bodies.API, name: 'x'.repeat(160) })
  const path = '/v1/contexts/' + api.id
  for (const q of ['AAPL', 'MSFT'])
    assert.equal(await status(alice, path + '/saved-queries', 'POST', { name: q, query: `{"symbol":"${q}"}` }), 201)
  Object.assign(f.rows.get(api.id)!, { fromId: randomUUID(), lineageId: randomUUID(), configVersion: 4 })
  manage(f.members[1].userId)
  const response = await bob(path + '/clone', 'POST')
  assert.equal(response.status, 201)
  const { context: copy, savedQueriesCopied } = await response.json()
  assert.equal(savedQueriesCopied, 2)
  assert.equal(copy.name.length, 160)
  assert.ok(copy.name.endsWith('x - [Cloned]'))
  assert.equal(copy.ownedBy, f.members[1].userId)
  assert.equal(copy.createdBy, f.members[1].userId)
  assert.equal(copy.configVersion, 1)
  assert.equal(copy.fromId, undefined)
  assert.equal(copy.uri, api.uri)
  assert.notDeepEqual(f.rows.get(copy.id)!.apiKeyEncrypted, f.rows.get(api.id)!.apiKeyEncrypted)
  manage(undefined)
  assert.deepEqual(await (await bob('/v1/me/secrets/context', 'POST', { recordId: copy.id })).json(), { apiKey: 'api_secret_1' })
  const queries = await (await bob('/v1/contexts/' + copy.id + '/saved-queries')).json()
  assert.deepEqual(queries.savedQueries.map((q: { name: string }) => q.name).sort(), ['AAPL', 'MSFT'])
  assert.equal((await (await alice(path + '/saved-queries')).json()).savedQueries.length, 2)
  const prompt = await make(alice, { entityType: 'Prompt', name: 'Ask', instructionContextIds: [text.id] })
  const promptCopy = (await (await alice('/v1/contexts/' + prompt.id + '/clone', 'POST')).json()).context
  assert.equal(promptCopy.name, 'Ask - [Cloned]')
  assert.deepEqual(promptCopy.instructionContextIds, [text.id])
  for (const kind of ['Memory', 'Sandbox']) {
    const source = await make(alice, bodies[kind])
    const refused = await alice('/v1/contexts/' + source.id + '/clone', 'POST')
    assert.deepEqual([refused.status, await refused.json()], [400, { error: 'not-clonable' }])
  }
  assert.equal(await status(alice, path + '/clone', 'POST', { name: 'Mine' }), 400)
  assert.equal(await status(alice, path + '/clone'), 405)
})

test('contexts: a delete removes the memory items and saved queries, and nothing else', async () => {
  const { f, alice } = setup()
  const memory = await make(alice, bodies.Memory)
  const db = await make(alice, bodies.Database)
  const keep = await make(alice, bodies.Memory)
  for (const id of [memory.id, keep.id])
    assert.equal(await status(alice, `/v1/contexts/${id}/memory`, 'POST', { content: 'Prefers short answers.' }), 201)
  assert.equal(await status(alice, `/v1/contexts/${db.id}/saved-queries`, 'POST', { name: 'All', query: '{}' }), 201)
  const children = (owner: string) => [...f.rows.values()].filter(r => r.ownerId === owner)
  assert.equal(children(memory.id).length, 1)
  for (const id of [memory.id, db.id]) {
    assert.equal(await status(alice, '/v1/contexts/' + id, 'DELETE'), 204)
    assert.equal(f.rows.has(id), false)
    assert.equal(children(id).length, 0)
    assert.equal(await status(alice, '/v1/contexts/' + id), 404)
  }
  assert.equal(children(keep.id).length, 1)
})

test('contexts: memory items are listed, added, changed and retired, and a Memory holding items keeps its kind and scope', async () => {
  const { f, alice, bob, put } = setup()
  const [me, them] = f.members.map(m => m.userId)
  const agent = put({ entityName: 'Member', entityType: 'Agent', name: 'Muse', status: 1 })
  f.rows.get(me)!.displayName = 'Alice'
  const { subjectScope: _, ...pairs } = bodies.Memory
  const memory = await make(alice, pairs)
  const path = `/v1/contexts/${memory.id}/memory`
  const added = await alice(path, 'POST', { content: ' Likes tea. ', category: 1, salience: 0.5 })
  assert.equal(added.status, 201)
  const { item } = await added.json()
  assert.deepEqual([item.content, item.subjectKey, item.authoredBy, item.status, item.category, item.ownerId],
    ['Likes tea.', '*', 2, 1, 1, memory.id])
  assert.ok(item.validFrom && item.partitionKey === undefined && item.contextVersion === undefined)
  for (const bad of [{}, { content: '' }, { content: 'x'.repeat(4001) }, { content: 'x', category: 'fact' }, { content: 'x', salience: 2 },
    { content: 'x', subjectKey: 'a' }, { content: 'x', status: 1 }, { content: 'x', authoredBy: 1 }])
    assert.equal(await status(alice, path, 'POST', bad), 400, JSON.stringify(bad))
  const at = (n: number) => `2026-12-0${n}T00:00:00.000Z`
  const item1 = put({ entityName: 'MemoryItem', contextVersion: 1, ownerId: memory.id, subjectKey: `${agent}:${me}`, content: 'Agent and Alice',
    status: 1, authoredBy: 0, updatedAt: at(1) })
  const item2 = put({ entityName: 'MemoryItem', contextVersion: 1, ownerId: memory.id, subjectKey: `${agent}:${them}`, content: 'Agent and Bob',
    status: 1, authoredBy: 1, updatedAt: at(2) })
  put({ entityName: 'MemoryItem', contextVersion: 1, ownerId: memory.id, subjectKey: `${agent}:${me}`, content: 'Old', status: -2,
    authoredBy: 0, updatedAt: at(3) })
  put({ entityName: 'MemoryItem', ownerId: memory.id, subjectKey: '*', content: 'Old design', status: 'active', updatedAt: at(4) })
  const list = async (query = '') => (await alice(path + query)).json()
  const first = await list()
  assert.equal(first.items.length, 3)
  assert.equal(first.subjectScope, 0)
  assert.equal(first.agentNames[agent], 'Muse')
  assert.equal(first.userNames[me], 'Alice')
  const contents = async (query: string) => (await list(query)).items.map((i: { content: string }) => i.content)
  assert.deepEqual(await contents('?agent=' + agent), ['Agent and Bob', 'Agent and Alice'])
  assert.deepEqual(await contents('?person=' + them), ['Agent and Bob'])
  assert.deepEqual(await contents(`?agent=${agent}&person=${me}`), ['Agent and Alice'])
  assert.deepEqual(await contents('?agent=*'), ['Likes tea.'])
  assert.deepEqual(await contents('?status=-2'), ['Old'])
  assert.equal((await list('?status=1,-2')).items.length, 4)
  assert.deepEqual(await contents('?authoredBy=1'), ['Agent and Bob'])
  for (const bad of ['?status=active', '?status=1,1', '?status=3', '?authoredBy=0,1', '?agent=bad', '?x=1', '?limit=51', '?after=bad'])
    assert.equal(await status(alice, path + bad), 400, bad)
  const one = await list('?limit=1')
  assert.equal(one.items.length, 1)
  const rest = await list('?limit=5&after=' + encodeURIComponent(one.next))
  assert.equal(rest.items.length, 2)
  assert.equal(rest.next, null)
  assert.equal(rest.agentNames, undefined)
  const counted = (await (await alice('/v1/contexts?ids=' + memory.id)).json()).contexts[0]
  assert.equal(counted.memoryCount, 3)
  assert.equal((await (await alice('/v1/contexts')).json()).contexts[0].memoryCount, 3)

  // A change, a delete and a restore.
  const itemPath = path + '/' + item1
  const changed = await (await alice(itemPath, 'PATCH', { content: 'Agent and Alice, corrected', locked: 1 })).json()
  assert.deepEqual([changed.item.content, changed.item.locked, changed.item.authoredBy], ['Agent and Alice, corrected', 1, 2])
  for (const bad of [{}, { locked: true }, { status: -1 }, { status: 2 }, { subjectKey: '*' }, { key: 'tone' }])
    assert.equal(await status(alice, itemPath, 'PATCH', bad), 400, JSON.stringify(bad))
  const removed = await (await alice(itemPath, 'DELETE')).json()
  assert.equal(removed.item.status, -1)
  assert.ok(removed.item.validTo)
  assert.equal(f.rows.has(item1), true)
  assert.equal((await list()).items.length, 2)
  const restored = await (await alice(itemPath, 'PATCH', { status: 1 })).json()
  assert.equal(restored.item.status, 1)
  assert.equal(restored.item.validTo, undefined)
  assert.equal(await status(alice, path + '/' + randomUUID(), 'PATCH', { locked: -1 }), 404)
  assert.equal(await status(alice, path + '/' + item2, 'GET'), 405)
  assert.equal(await status(bob, itemPath, 'PATCH', { locked: -1 }), 404)
  const other = await make(alice, bodies.Memory)
  assert.equal(await status(alice, `/v1/contexts/${other.id}/memory/${item2}`, 'DELETE'), 404)
  const text = await make(alice, bodies.Text)
  assert.equal(await status(alice, `/v1/contexts/${text.id}/memory`), 404)

  // A brief slot keeps one active item per subject and key.
  const slot = { entityName: 'MemoryItem', contextVersion: 1, ownerId: memory.id, subjectKey: `${agent}:${me}`, key: 'tone', authoredBy: 0 }
  const older = put({ ...slot, content: 'Formal', status: -2, updatedAt: at(5) })
  const newer = put({ ...slot, content: 'Casual', status: 1, updatedAt: at(6) })
  await alice(path + '/' + older, 'PATCH', { status: 1 })
  assert.deepEqual([f.rows.get(older)!.status, f.rows.get(newer)!.status, f.rows.get(newer)!.supersededById], [1, -2, older])

  // The Memory now holds items: its kind and scope stay.
  const memoryPath = '/v1/contexts/' + memory.id
  for (const change of [{ ...pairs, subjectScope: 2 }, bodies.Text]) {
    const response = await alice(memoryPath, 'PUT', change)
    assert.deepEqual([response.status, await response.json()], [409, { error: 'memory-not-empty' }])
  }
  assert.equal(await status(alice, memoryPath, 'PUT', { ...pairs, subjectScope: 0, name: 'Pairs' }), 200)
  assert.equal(await status(alice, '/v1/contexts/' + other.id, 'PUT', { ...bodies.Memory, subjectScope: 3 }), 200)
  assert.equal(await status(alice, '/v1/contexts/' + other.id, 'PUT', bodies.Text), 200)
})

test('contexts: saved queries belong to a Database, MCP or API context', async () => {
  const { alice, bob } = setup()
  const db = await make(alice, bodies.Database)
  const path = `/v1/contexts/${db.id}/saved-queries`
  const created = await alice(path, 'POST', { name: 'Open orders', prompt: 'Orders still open', query: '{"status": "open"}' })
  assert.equal(created.status, 201)
  const { savedQuery } = await created.json()
  assert.deepEqual([savedQuery.name, savedQuery.prompt, savedQuery.ownerId, savedQuery.contextVersion], ['Open orders', 'Orders still open', db.id, undefined])
  for (const bad of [{}, { name: '', query: 'q' }, { name: 'x' }, { name: 'x', query: 'q', extra: 1 }, { name: 'x'.repeat(121), query: 'q' },
    { name: 'x', query: 'q', prompt: 'x'.repeat(2001) }, { name: 'x', query: 'x'.repeat(50001) }])
    assert.equal(await status(alice, path, 'POST', bad), 400, JSON.stringify(bad))
  await alice(path, 'POST', { name: 'All', query: '{}' })
  const page = await (await alice(path + '?limit=1')).json()
  assert.equal(page.savedQueries.length, 1)
  const next = await (await alice(path + '?limit=1&after=' + encodeURIComponent(page.next))).json()
  assert.equal(next.next, null)
  assert.notEqual(next.savedQueries[0].id, page.savedQueries[0].id)
  assert.equal(await status(alice, path + '?x=1'), 400)
  const one = path + '/' + savedQuery.id
  const saved = await (await alice(one, 'PUT', { name: 'Open', query: '{"open": true}' })).json()
  assert.deepEqual([saved.savedQuery.name, saved.savedQuery.prompt, saved.savedQuery.createdAt], ['Open', undefined, savedQuery.createdAt])
  assert.equal(await status(alice, one, 'PUT', { name: 'Open' }), 400)
  assert.equal(await status(alice, one, 'PATCH', { name: 'Open' }), 405)
  assert.equal(await status(bob, one, 'DELETE'), 404)
  assert.equal(await status(bob, path), 404)
  assert.equal(await status(alice, one, 'DELETE'), 204)
  assert.equal(await status(alice, one, 'DELETE'), 404)
  const text = await make(alice, bodies.Text)
  assert.equal(await status(alice, `/v1/contexts/${text.id}/saved-queries`), 404)
  const mcp = await make(alice, bodies.MCP)
  assert.equal(await status(alice, `/v1/contexts/${mcp.id}/saved-queries`, 'POST', { name: 'Tools', query: 'list' }), 201)
})

test('contexts: the agents read lists the agents and Prompts that use a context', async () => {
  const { f, alice, bob, manage, put } = setup()
  const [me, them] = f.members.map(m => m.userId)
  const memory = await make(alice, bodies.Memory)
  const text = await make(alice, bodies.Text)
  const agent = (fields: Record<string, unknown>) => put({ entityName: 'Member', entityType: 'Agent', status: 1, ...fields })
  const mine = agent({ name: 'Muse', tagline: 'Writes', avatar: 'https://cdn.example.com/a.png', ownedBy: me, updatedAt: '2026-12-02',
    instructionContextIds: [text.id], memories: [{ contextId: memory.id, read: 1, write: 1 }] })
  const team = agent({ name: 'Scout', ownedBy: them, updatedAt: '2026-12-03', contextIds: [text.id], status: -1 })
  agent({ name: 'Bob’s own', agentType: 'User', ownedBy: them, updatedAt: '2026-12-04', contextIds: [text.id] })
  agent({ name: 'Elsewhere', ownedBy: me, solutionId: 'pennkin', contextIds: [text.id] })
  agent({ name: 'Gone', ownedBy: me, garbageBinAt: '2026-12-01', contextIds: [text.id] })
  agent({ name: 'Unrelated', ownedBy: me, contextIds: [randomUUID()] })
  const prompt = await make(alice, { entityType: 'Prompt', name: 'Ask', instructionContextIds: [text.id] })
  await make(bob, { entityType: 'Prompt', name: 'Bob asks' })
  const read = async (who: Call, id: string) => (await who(`/v1/contexts/${id}/agents`)).json()
  assert.deepEqual(await read(alice, text.id), { agents: [{ id: mine, name: 'Muse', tagline: 'Writes', status: 1,
    avatar: 'https://cdn.example.com/a.png', updatedAt: '2026-12-02', uses: [1] }], prompts: [{ id: prompt.id, name: 'Ask', uses: [1] }] })
  assert.deepEqual((await read(alice, memory.id)).agents.map((a: { uses: number[] }) => a.uses), [[2]])
  manage(me)
  const managed = await read(alice, text.id)
  assert.deepEqual(managed.agents.map((a: { id: string; status: number }) => [a.id, a.status]), [[team, -1], [mine, 1]])
  assert.equal(await status(alice, `/v1/contexts/${text.id}/agents`, 'POST'), 405)
  assert.equal(await status(alice, `/v1/contexts/${text.id}/agents?x=1`), 400)
})

test('contexts: the options read offers the pick lists, models, search services and the caller’s own sandboxes', async () => {
  const { f, alice, own } = setup()
  own(randomUUID(), f.members[1].userId)
  own(randomUUID(), f.members[0].userId, 'https://example.com')
  const response = await alice('/v1/contexts/options')
  assert.equal(response.status, 200)
  const options = await response.json()
  assert.deepEqual(options.authPlacements.map((c: { code: number }) => c.code), [0, 1, 2, 3, 4, 5])
  const engine = (code: number) => options.databaseEngines.find((e: { code: number }) => e.code === code)
  assert.deepEqual([engine(0).canQuery, engine(2).canQuery, engine(8).canQuery, engine(2).group], [1, 1, -1, 'NoSQL'])
  assert.deepEqual(options.storageEngines.map((e: { canRead: number }) => e.canRead), [1, 1, -1, 1, -1])
  assert.deepEqual(options.platformRecordTypes, [{ entityName: 'Stock', ownOrganizationOnly: -1 },
    { entityName: 'Data', ownOrganizationOnly: 1, fixedField: 'entityType' }])
  assert.deepEqual(options.subjectScopes.map((c: { code: number }) => c.code), [0, 1, 2, 3])
  assert.deepEqual(options.memoryStatuses.map((c: { code: number }) => c.code), [1, -1, -2])
  assert.ok(options.models.defaultModel.some((m: { model: string }) => m.model === '@default:fast'))
  assert.ok(options.models.memoryModel.some((m: { model: string }) => m.model === 'anthropic/claude-haiku-5.5'))
  assert.ok(!options.models.defaultModel.some((m: { model: string }) => m.model === '@default:imagePlace'))
  assert.ok(options.webSearchServices.some((m: { model: string }) => m.model === 'exa'))
  assert.equal(typeof options.webSearchDefaults.service, 'string')
  assert.deepEqual(options.sandboxes, [{ id: sandboxId, name: 'llm-8080' }])
  assert.equal(await status(alice, '/v1/contexts/options?x=1'), 400)
  assert.equal(await status(alice, '/v1/contexts/options', 'POST', {}), 405)
  const items = f.db.data.items as unknown as { query: unknown }
  const query = items.query
  items.query = () => ({ fetchAll: async () => { throw Error('down') } })
  const down = await alice('/v1/contexts/options')
  assert.deepEqual([down.status, await down.json()], [503, { error: 'options-unavailable' }])
  items.query = query
})

test('contexts: a save keeps creator, owner and provenance, counts result-shaping changes, and refuses a lost race', async () => {
  const { f, alice } = setup()
  const api = await make(alice, bodies.API)
  const path = '/v1/contexts/' + api.id
  const origin = { fromId: randomUUID(), fromTS: 1766500000, lineageId: randomUUID() }
  Object.assign(f.rows.get(api.id)!, origin)
  const save = async (body: Record<string, unknown>) => (await (await alice(path, 'PUT', body)).json()).context
  let saved = await save({ ...bodies.API, tagline: 'Live quotes', referenceUrl: 'https://docs.example.com/v2' })
  assert.deepEqual([saved.configVersion, saved.cacheFlushedAt, saved.fromId, f.rows.get(api.id)!.lineageId], [1, undefined, origin.fromId, origin.lineageId])
  saved = await save({ ...bodies.API, description: 'Prices' })
  assert.deepEqual([saved.configVersion, saved.cacheFlushedAt], [2, undefined])
  saved = await save({ ...bodies.API, description: 'Prices', apiKey: 'new_key' })
  assert.equal(saved.configVersion, 3)
  saved = await save({ ...bodies.API, description: 'Prices', apiKey: 'new_key', postprocessJS: 'output = result.data' })
  assert.equal(saved.configVersion, 4)
  assert.ok(saved.cacheFlushedAt)
  const flushed = saved.cacheFlushedAt
  saved = await save({ ...bodies.API, description: 'Prices', postprocessJS: 'output = result.data', name: 'Quotes 2' })
  assert.deepEqual([saved.configVersion, saved.cacheFlushedAt], [5, flushed])
  assert.equal(await status(alice, path, 'PUT', { ...bodies.API, fromId: randomUUID() }), 400)
  const prompt = await make(alice, bodies.Prompt)
  const renamed = await (await alice('/v1/contexts/' + prompt.id, 'PUT', { ...bodies.Prompt, name: 'Brief' })).json()
  assert.ok(renamed.context.cacheFlushedAt)
  const text = await make(alice, bodies.Text)
  assert.equal((await (await alice('/v1/contexts/' + text.id, 'PUT', { ...bodies.Text, content: 'Write warmly.' })).json()).context.configVersion, 2)

  // Another save between this one's read and write wins; this one is refused.
  const data = f.db.data as unknown as { item: (id: string, partition: string) => { read: () => Promise<{ resource: unknown }> } }
  const item = data.item
  data.item = (id, partition) => {
    const real = item(id, partition)
    return id === api.id ? { ...real, read: async () => ({ resource: { ...(await real.read()).resource as object, _etag: 'stale' } }) } : real
  }
  const lost = await alice(path, 'PUT', bodies.API)
  assert.deepEqual([lost.status, await lost.json()], [409, { error: 'changed' }])
  assert.equal(await status(alice, path, 'DELETE'), 409)
  data.item = item
})

test('contexts: execution and drafting require valid inputs, unrelated paths remain unavailable', async () => {
  const { alice } = setup()
  const db = await make(alice, bodies.Database)
  for (const path of ['/' + db.id + '/schema', '/' + db.id + '/chat', '/ai/tagline', '/ai/query'])
    assert.equal(await status(alice, '/v1/contexts' + path, 'POST', {}), 400, path)
  assert.equal(await status(alice, '/v1/contexts/' + db.id + '/run', 'POST', { args: 'bad' }), 400)
  for (const [method, path] of [['GET', `/${db.id}/runs/${randomUUID()}`],
    ['GET', `/sandboxes/${sandboxId}/capabilities`], ['GET', `/${db.id}/documents`], ['GET', `/${db.id}/memory/${randomUUID()}/x`]])
    assert.equal(await status(alice, '/v1/contexts' + path, method, method === 'POST' ? {} : undefined), 404, path)
})

const remote = { skip: !process.env.TEST_REMOTE }
async function clean(f: ReturnType<typeof remoteFixture>) {
  const { resources } = await f.db.data.items.query<string>('SELECT VALUE c.id FROM c', { partitionKey: f.organizationId }).fetchAll()
  for (const id of resources) await f.db.data.item(id, f.organizationId).delete()
}

test('remote contexts: list pages, searches, filters by kind and reads by id', remote, async t => {
  const f = remoteFixture()
  const api = createApi(openOrganization(f.organizationId, f.db))
  const [alice, bob] = f.members.map(m => client(api, m.token))
  t.after(() => clean(f))
  const ids: string[] = []
  for (const body of [{ ...bodies.Text, name: 'Weekly digest' }, { ...bodies.Database, name: 'Order lookup' },
    { ...bodies.Memory, name: 'People', description: 'What the team prefers' }])
    ids.push((await make(alice, body)).id)
  await make(bob, { ...bodies.Text, name: 'Bob only' })
  const me = f.members[0].userId
  await f.db.data.items.create({ id: randomUUID(), partitionKey: f.organizationId, organizationId: f.organizationId,
    entityName: 'Context', entityType: 'Article', draftVersion: 1, name: 'Weekly article', createdBy: me, ownedBy: me,
    updatedAt: new Date().toISOString() })
  await f.db.data.items.create({ id: randomUUID(), partitionKey: f.organizationId, organizationId: f.organizationId,
    entityName: 'Context', entityType: 'Text', name: 'Weekly old text', createdBy: me, ownedBy: me, updatedAt: new Date().toISOString() })
  assert.equal(await status(alice, `/v1/contexts/${ids[2]}/memory`, 'POST', { content: 'Prefers tea.' }), 201)
  const first = await (await alice('/v1/contexts?limit=2')).json()
  assert.equal(first.contexts.length, 2)
  assert.ok(first.next)
  const second = await (await alice('/v1/contexts?limit=2&after=' + encodeURIComponent(first.next))).json()
  assert.deepEqual([...first.contexts, ...second.contexts].map((c: { id: string }) => c.id).sort(), [...ids].sort())
  assert.equal(second.next, null)
  assert.equal([...first.contexts, ...second.contexts].find((c: { id: string }) => c.id === ids[2]).memoryCount, 1)
  const names = async (query: string) => (await (await alice('/v1/contexts?' + query)).json()).contexts.map((c: { id: string }) => c.id)
  assert.deepEqual(await names('q=WEEKLY'), [ids[0]])
  assert.deepEqual(await names('q=team prefers'), [ids[2]])
  assert.deepEqual(await names('q=order%20LOOK'), [ids[1]])
  assert.deepEqual(await names('kinds=Database,Memory'), [ids[2], ids[1]])
  assert.equal(await status(alice, '/v1/contexts?kinds=Article'), 400)
  assert.deepEqual(await names(`ids=${ids[2]},${ids[0]},${randomUUID()}`), [ids[2], ids[0]])
  assert.equal((await (await bob('/v1/contexts')).json()).contexts.length, 1)
  assert.equal(await status(alice, '/v1/contexts?after=bad'), 400)
  assert.equal(await status(alice, '/v1/contexts?limit=51'), 400)
  assert.equal(await status(alice, '/v1/contexts?ids=nope'), 400)
})

test('remote contexts: children, the agents read, clone and delete run on the database', remote, async t => {
  const f = remoteFixture()
  const api = createApi(openOrganization(f.organizationId, f.db))
  const [alice] = f.members.map(m => client(api, m.token))
  t.after(() => clean(f))
  const me = f.members[0].userId
  const memory = await make(alice, bodies.Memory)
  const text = await make(alice, bodies.Text)
  const db = await make(alice, bodies.Database)
  const agentId = randomUUID()
  await f.db.data.items.create({ id: agentId, partitionKey: f.organizationId, organizationId: f.organizationId, entityName: 'Member',
    entityType: 'Agent', name: 'Muse', status: 1, ownedBy: me, updatedAt: new Date().toISOString(), contextIds: [db.id],
    instructionContextIds: [text.id], memories: [{ contextId: memory.id, read: 1, write: 1 }] })
  const prompt = await make(alice, { entityType: 'Prompt', name: 'Ask', instructionContextIds: [text.id], contextIds: [db.id] })
  for (const [id, uses] of [[db.id, [0]], [text.id, [1]], [memory.id, [2]]] as const) {
    const read = await (await alice(`/v1/contexts/${id}/agents`)).json()
    assert.deepEqual(read.agents.map((a: { id: string; uses: number[] }) => [a.id, a.uses]), [[agentId, uses]])
  }
  assert.deepEqual((await (await alice(`/v1/contexts/${text.id}/agents`)).json()).prompts, [{ id: prompt.id, name: 'Ask', uses: [1] }])

  const path = `/v1/contexts/${memory.id}/memory`
  const ids: string[] = []
  for (const content of ['One', 'Two', 'Three']) ids.push((await (await alice(path, 'POST', { content })).json()).item.id)
  await alice(path + '/' + ids[0], 'DELETE')
  const page = await (await alice(path + '?limit=1&status=1,-1&authoredBy=2&agent=*')).json()
  assert.equal(page.items.length, 1)
  assert.ok(page.agentNames && page.userNames)
  const more = await (await alice(path + '?limit=5&status=1,-1&after=' + encodeURIComponent(page.next))).json()
  assert.equal(page.items.length + more.items.length, 3)
  assert.deepEqual((await (await alice(path + '?person=' + me)).json()).items, [])
  const response = await alice('/v1/contexts/' + memory.id, 'PUT', { ...bodies.Memory, subjectScope: 2 })
  assert.equal(response.status, 409)

  for (const name of ['A', 'B']) await alice(`/v1/contexts/${db.id}/saved-queries`, 'POST', { name, query: '{}' })
  const copy = await (await alice(`/v1/contexts/${db.id}/clone`, 'POST')).json()
  assert.equal(copy.savedQueriesCopied, 2)
  const listed = await (await alice(`/v1/contexts/${copy.context.id}/saved-queries?limit=1`)).json()
  assert.equal(listed.savedQueries.length, 1)
  assert.ok(listed.next)
  for (const id of [memory.id, copy.context.id]) assert.equal(await status(alice, '/v1/contexts/' + id, 'DELETE'), 204)
  const { resources: left } = await f.db.data.items.query<string>({ query: 'SELECT VALUE c.id FROM c WHERE ARRAY_CONTAINS(@owners, c.ownerId)',
    parameters: [{ name: '@owners', value: [memory.id, copy.context.id] }] }, { partitionKey: f.organizationId }).fetchAll()
  assert.deepEqual(left, [])
})

test('text context tags are editable and validated', async () => {
  const { alice } = setup()
  const context = await make(alice, {...bodies.Text, tags:['Field notes','摘录']})
  const path = '/v1/contexts/' + context.id
  assert.deepEqual((await (await alice(path)).json()).context.tags, ['Field notes','摘录'])
  assert.equal(await status(alice,path,'PUT',{...bodies.Text,tags:['one,two']}),400)
  assert.deepEqual((await (await alice(path,'PUT',{...bodies.Text,tags:[]})).json()).context.tags,[])
})
