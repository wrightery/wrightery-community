import { createCipheriv, createDecipheriv, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import type { Database } from './store.js'

export const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}'
export const uuidPattern = new RegExp(`^${uuid}$`)
export type Sealed = { version: number; iv: string; tag: string; cipher: string }
export type Key = { keyId: string; createdBy?: string; userId?: string; secretEncrypted: Sealed }
/** What a request proved who it is with: a member's key, the organization's key, or a session (today the API's own
 *  single-use live dictation ticket). */
export type Credential = 'user-key' | 'organization-key' | 'live-ticket' | 'session'

// AES-256-GCM with a fresh IV per value, under the installation's encryption key.
export function seal(text: string, key: Buffer): Sealed {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const encrypted = Buffer.concat([cipher.update(text), cipher.final()])
  return { version: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), cipher: encrypted.toString('base64') }
}
export function unseal(field: Sealed, key: Buffer) {
  if (field.version !== 1) throw Error('Unsupported key format')
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(field.iv, 'base64'), { authTagLength: 16 })
  decipher.setAuthTag(Buffer.from(field.tag, 'base64'))
  return Buffer.concat([decipher.update(field.cipher, 'base64'), decipher.final()]).toString()
}
const decrypt = (row: Key, key: Buffer) => unseal(row.secretEncrypted, key)

export function matches(row: Key, keyId: string, secret: string, key: Buffer) {
  const expected = Buffer.from(row.keyId + '_' + decrypt(row, key))
  const supplied = Buffer.from(keyId + '_' + secret)
  return supplied.length === expected.length && timingSafeEqual(supplied, expected)
}

/**
 * Whether `userId` owns a record (owner, 2026-12-26: only a record's owner changes it): its `ownedBy`, set to the
 * creator when it is made, or `createdBy` for a row written before `ownedBy` existed. No one else may update or delete
 * it, the organization's owner and Admins included.
 */
export const owns = (row: { ownedBy?: unknown; createdBy?: unknown }, userId: string) => (row.ownedBy ?? row.createdBy) === userId
/** The answer's `editable` field: `1` when the caller may change the record (they own it), else `-1`. */
export const editable = (row: { ownedBy?: unknown; createdBy?: unknown }, userId: string) => owns(row, userId) ? 1 : -1

export type RecordHeader = { id: string; partitionKey: string; organizationId: string; entityName: string
  entityType?: string; pending?: boolean; status?: unknown; authProvider?: string; externalId?: string; signIns?: unknown
  ownedBy?: string; roleIds?: string[]; isRootAdmin?: boolean }
export type SignInIdentity = { authProvider: string; externalId: string }

/**
 * The sign-ins linked to a User record besides its own (`signIns`): an operator links a person's sign-in through another
 * application's sign-in service to their one account (API 01). Each is a provider and that provider's subject, both
 * non-empty text; anything else is ignored. An email address is never an identity.
 */
export function linkedSignIns(row: RecordHeader): SignInIdentity[] {
  const one = (value: unknown): value is SignInIdentity => !!value && typeof value === 'object' &&
    typeof (value as SignInIdentity).authProvider === 'string' && !!(value as SignInIdentity).authProvider &&
    typeof (value as SignInIdentity).externalId === 'string' && !!(value as SignInIdentity).externalId
  return Array.isArray(row.signIns) ? row.signIns.filter(one) : []
}
/** Every sign-in a User record answers to: its own `authProvider` + `externalId` first, then the linked ones. */
export function signInsOf(row: RecordHeader): SignInIdentity[] {
  const own = row.authProvider && row.externalId ? [{ authProvider: row.authProvider, externalId: row.externalId }] : []
  return [...own, ...linkedSignIns(row)]
}
/** The sign-in services a User record signs in through: its own `authProvider` first, then the linked ones'. */
export function providersOf(row: RecordHeader): string[] {
  return [row.authProvider ?? '', ...linkedSignIns(row).map(one => one.authProvider)]
}

// Status is a numeric code: 1 active, -1 disabled; a record without status is active. A positive
// code can be used; any other value is refused.
export const ACTIVE = 1
export const DISABLED = -1
export function usable(status: unknown) {
  return status === undefined || status === null || Number.isInteger(status) && (status as number) > 0
}
export function active(row: RecordHeader | undefined, org: string, id: string): row is RecordHeader {
  return !!row && row.id === id && row.organizationId === org && row.partitionKey === org &&
    !row.pending && !('garbageBinAt' in row) && usable(row.status)
}

type Stored = RecordHeader & Key & { createdAt: string; lastUsedAt?: string }
export function isUser(row: RecordHeader) {
  return row.entityName === 'User' || row.entityName === 'Member' && row.entityType === 'User'
}

export function memberKeys(db: Database, organizationId: string, userId: string) {
  const id = 'user-api-key-' + userId
  async function read(): Promise<Stored | undefined> {
    const { resource } = await db.settings.item(id, organizationId).read<Stored>()
    if (resource && (!active(resource, organizationId, id) || resource.entityName !== 'UserApiKey' ||
        resource.entityType !== 'Bearer' || resource.userId !== userId || !uuidPattern.test(resource.keyId)))
      throw Error('Invalid key record')
    return resource
  }
  const status = (row?: Stored) => row ? { exists: true, createdAt: row.createdAt,
    createdBy: row.createdBy, lastUsedAt: row.lastUsedAt } : { exists: false }
  async function issue(createdBy: string, solutionId?: string) {
    let row = await read()
    let created = false
    if (!row) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', db.encryptionKey, iv)
      const encrypted = Buffer.concat([cipher.update(randomBytes(24).toString('hex')), cipher.final()])
      const now = new Date().toISOString()
      const candidate = { id, partitionKey: organizationId, organizationId, entityName: 'UserApiKey',
        entityType: 'Bearer', userId, createdBy, updatedBy: createdBy, ownedBy: createdBy, ownedAt: now,
        createdAt: now, updatedAt: now, solutionId, keyId: randomUUID(),
        secretEncrypted: { version: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'),
          cipher: encrypted.toString('base64') } }
      try {
        await db.settings.items.create(candidate)
        row = candidate
        created = true
      } catch (error) {
        if ((error as { code?: number }).code !== 409) throw error
        row = await read()
        if (!row) throw Error('Concurrent change')
      }
    }
    const secret = decrypt(row, db.encryptionKey)
    if (!/^[0-9a-f]{48}$/.test(secret)) throw Error('Invalid key')
    return { userId, created, key: status(row), token: `wu_${organizationId}_${userId}_${row.keyId}_${secret}` }
  }
  return { status: async () => status(await read()), issue }
}

// Only registered settings are visible. Never pass a client-supplied database path to Cosmos.
const connections = new Map([['openai', { prefix: 'setting-user-openai-', type: 'UserOpenAI' }],
  ['anthropic', { prefix: 'setting-user-anthropic-', type: 'UserAnthropic' }]])
async function connection(db: Database, org: string, userId: string, kind: string) {
  const spec = connections.get(kind)
  if (!spec) return
  const id = spec.prefix + userId
  const { resource } = await db.settings.item(id, org).read<RecordHeader & { apiKeyEncrypted?: Sealed }>()
  if (resource && (!active(resource, org, id) || resource.entityName !== 'Setting' ||
      resource.entityType !== spec.type || resource.ownedBy && resource.ownedBy !== userId)) throw Error('Invalid connection')
  return { encrypted: resource?.apiKeyEncrypted }
}

export function connectionStatus(db: Database, org: string, userId: string) {
  return async (kind: string) => {
    const setting = await connection(db, org, userId, kind)
    if (setting) return { configured: !!setting.encrypted, canReveal: false }
  }
}

// Server transport only. The status endpoint never decrypts the key.
export async function openAIKey(db: Database, owner: { organizationId: string; userId: string }) {
  return providerKey(db, owner, 'openai')
}

// A person's own key for a model provider: OpenAI for the catalog's GPT models, Anthropic for its Claude models.
export async function providerKey(db: Database, owner: { organizationId: string; userId: string }, provider: 'openai' | 'anthropic') {
  const field = (await connection(db, owner.organizationId, owner.userId, provider))?.encrypted
  return field && unseal(field, db.encryptionKey)
}
