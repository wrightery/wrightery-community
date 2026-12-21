import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { parseOrganization, openOrganization, createApi } from '@wrightery/api'
import { checkApi, member, client } from '@wrightery/api/testing'

test('one installation, private agent CRUD and durable organization binding', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'community-'))
  t.after(() => rmSync(directory, { recursive: true }))
  const members = [member('alice'), member('bob')]
  const config = { organizationId: 'studio-example', members }
  const org = () => openOrganization(parseOrganization(config), directory)
  assert.throws(() => parseOrganization([config]))
  assert.throws(() => parseOrganization({ ...config, members: [members[0], members[0]] }))
  assert.throws(() => parseOrganization({ ...config, organizations: [] }))
  const first = org()
  try {
    await checkApi(createApi(first.resolve), config.organizationId, members[0], members[1])
  } finally { first.close() }

  assert.throws(() => openOrganization({ ...parseOrganization(config), organizationId: 'other' },
    directory), /already bound/)
  const restarted = org()
  try {
    const call = client(createApi(restarted.resolve), members[0].token)
    const { agents } = await (await call('/agents')).json()
    assert.deepEqual(agents.map((a: { name: string }) => a.name), ['Illustrator'])
  } finally { restarted.close() }
})
