import { chatOrigin } from './editor-chat.js'
import { sourceStorage } from './source-storage.js'
import { publicStorage } from './public-storage.js'
import { gatewayFrom, type Gateway } from './gateway.js'
import { CosmosClient, type Container } from '@azure/cosmos'
import { randomUUID } from 'node:crypto'
import type { MongoConnect } from './network.js'

// fetch and mongo are the outbound network a capability run uses: the platform's own unless a test passes stubs.
export type Database = { data: Container; settings: Container; encryptionKey: Buffer; sourceFiles?: ReturnType<typeof sourceStorage>
  enqueueSocial?: (id: string, org: string, member: string) => Promise<void>
  publicFiles?: ReturnType<typeof publicStorage>
  memberChatOrigin?: string; gateway?: Gateway; fetch?: typeof fetch; mongo?: MongoConnect }
export type Agent = { id: string; name: string; instructions: string }
type Draft = Omit<Agent, 'id'>
type Document = Agent & { organizationId: string; partitionKey: string; ownedBy: string
  entityName: string; _etag: string; solutionId?: string }

export function connect(env: Partial<NodeJS.ProcessEnv> = process.env): Database {
  const { WRIGHTERY_PROFILE: profile, DATABASE_URI: endpoint, DATABASE_KEY: key,
    DATABASE_ID: name, DATABASE_CONTAINER_ID_FOR_DATA: data,
    DATABASE_CONTAINER_ID_FOR_SETTINGS: settings, ENCRYPTION_KEY } = env
  const account = /^https:\/\/([a-z0-9-]+)\.documents\.azure\.com(?::443)?\/?$/.exec(endpoint ?? '')?.[1]
  const encryptionKey = Buffer.from(ENCRYPTION_KEY ?? '', 'base64')
  if (!endpoint || !account || !key || !name || !data || !settings || data === settings ||
      encryptionKey.length !== 32 || !(profile === 'development' && account.endsWith('-dev') ||
      profile === 'production' && env.NODE_ENV === 'production' && account.endsWith('-prod')))
    throw Error('Invalid remote database settings')
  const db = new CosmosClient({ endpoint, key }).database(name)
  const gateway = gatewayFrom(env)
  const publicFiles = publicStorage(env)
  const sourceFiles = sourceStorage(env)
  return { data: db.container(data), settings: db.container(settings), encryptionKey, sourceFiles, enqueueSocial: sourceFiles?.social,
    ...(publicFiles ? { publicFiles } : {}),
    memberChatOrigin: chatOrigin(env.MEMBER_CHAT_ORIGIN, profile === 'development'),
    ...(gateway ? { gateway } : {}) }
}

const project = ({ id, name, instructions }: Agent): Agent => ({ id, name, instructions })

// Keep new private drafts distinct from full Platform Agent records until schema migration.
export function agentStore(data: Container, organizationId: string, owner: string, solutionId?: string) {
  const entityName = 'MemberAgentDraft'
  async function read(id: string) {
    const { resource: row } = await data.item(id, organizationId).read<Document>()
    if (row && row.partitionKey === organizationId && row.organizationId === organizationId &&
        row.solutionId === solutionId && row.entityName === entityName && row.ownedBy === owner && row.id === id) return row
  }

  async function change(id: string, draft?: Partial<Draft>) {
    const row = await read(id)
    if (!row) return
    const item = data.item(id, organizationId)
    const options = { accessCondition: { type: 'IfMatch', condition: row._etag } }
    try {
      if (!draft) {
        await item.delete(options)
        return project(row)
      }
      const updated = { ...row, name: draft.name ?? row.name, instructions: draft.instructions ?? row.instructions }
      await item.replace(updated, options)
      return project(updated)
    } catch (error) {
      if ((error as { code?: number }).code !== 404) throw error
    }
  }

  return {
    async get(id: string) {
      const row = await read(id)
      return row && project(row)
    },
    async list(after: string, limit: number, query: string) {
      const { resources } = await data.items.query<Agent>({
        query: `SELECT TOP @count c.id, c.name, c.instructions FROM c
          WHERE c.organizationId = @org AND c.entityName = @kind AND c.ownedBy = @owner
          AND ${solutionId ? 'c.solutionId = @app' : 'NOT IS_DEFINED(c.solutionId)'}
          AND c.id > @after AND CONTAINS(c.name, @query, true) ORDER BY c.id`,
        parameters: [
          ...(solutionId ? [{ name: '@app', value: solutionId }] : []),
          { name: '@count', value: limit + 1 }, { name: '@org', value: organizationId },
          { name: '@kind', value: entityName }, { name: '@owner', value: owner },
          { name: '@after', value: after }, { name: '@query', value: query },
        ],
      }, { partitionKey: organizationId }).fetchAll()
      const agents = resources.slice(0, limit)
      return { agents, next: resources.length > limit ? agents.at(-1)!.id : null }
    },
    async add(draft: Draft) {
      const agent = { id: randomUUID(), ...draft }
      await data.items.create({ ...agent, entityName, ownedBy: owner, createdBy: owner,
        organizationId, partitionKey: organizationId, solutionId })
      return agent
    },
    update: (id: string, draft: Partial<Draft>) => change(id, draft),
    remove: (id: string) => change(id),
  }
}
