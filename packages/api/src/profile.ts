import { active, isUser, type RecordHeader } from './credentials.js'
import { condition, json, missing } from './responses.js'
import type { Database } from './store.js'

// A person's own profile, saved with their own key (API 02): the fields they edit themselves, never their email,
// status or roles. A field left out keeps its value and one sent empty is removed; an empty handle becomes the
// record's ID. A changed handle must be free across the organization's people and agents, ignoring case; a changed
// photo must be this person's own upload, `{org}/avatar/{id}.jpeg`; a time zone must be an IANA one.

const LIMITS = { firstName: 64, lastName: 64, displayName: 80, handle: 40, specialty: 80, tagline: 200, description: 10_000, timeZone: 64,
  avatar: 2048 } as const
type Field = keyof typeof LIMITS
const FIELDS = Object.keys(LIMITS) as Field[]
const PROFILE = ['id', 'email', 'firstName', 'lastName', 'displayName', 'handle', 'avatar', 'specialty', 'tagline', 'description', 'timeZone']
export const HANDLE_PATTERN = /^[A-Za-z0-9_-]{3,36}$/
const RECORD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Row = RecordHeader & Record<string, unknown> & { _etag?: string }

/** The profile as `GET …/profile` answers it: every field as text, "" when it has none. */
export function profileOf(row: Record<string, unknown>) {
  return Object.fromEntries(PROFILE.map(key => [key, typeof row[key] === 'string' ? row[key] : '']))
}

const isTimeZone = (zone: string) => {
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); return true } catch { return false }
}

/** The change a body asks for, or the reason it can't be saved. */
function changeOf(body: unknown): Partial<Record<Field, string | null>> | string {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'Send the profile’s fields.'
  const change: Partial<Record<Field, string | null>> = {}
  for (const [key, value] of Object.entries(body)) {
    if (!FIELDS.includes(key as Field)) return `${key} isn’t a profile field.`
    const field = key as Field
    if (field === 'avatar' && value === null) { change.avatar = null; continue }
    if (typeof value !== 'string' || value.length > LIMITS[field]) return `${field} must be text of at most ${LIMITS[field]} characters.`
    if (field === 'timeZone' && value && !isTimeZone(value)) return 'timeZone must be an IANA time zone.'
    change[field] = value
  }
  return change
}

/** Whether a photo is this record's own upload: its stored file, `{org}/avatar/{id}.jpeg`, on an https host. */
function ownPhoto(url: string, org: string, id: string) {
  try {
    const parsed = new URL(url)
    const local = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost'
    return (parsed.protocol === 'https:' || local) && parsed.pathname.endsWith(`/${org}/avatar/${id}.jpeg`)
  } catch {
    return false
  }
}

export function profileWrite(db: Database, org: string, userId: string) {
  /** Whether another person or agent of the organization holds this handle, ignoring case (one namespace for all). */
  async function taken(handle: string) {
    const { resources } = await db.data.items.query<string>({
      query: `SELECT TOP 1 VALUE c.id FROM c WHERE c.organizationId = @org AND c.id != @self AND IS_STRING(c.handle)
        AND LOWER(c.handle) = @key AND (c.entityName = 'Member' OR c.entityName = 'User' OR c.entityName = 'Agent' OR c.entityName = 'Human')`,
      parameters: [{ name: '@org', value: org }, { name: '@self', value: userId }, { name: '@key', value: handle.toLowerCase() }],
    }, { partitionKey: org }).fetchAll()
    return resources.length > 0
  }

  return async (request: Request) => {
    const change = changeOf(await request.json().catch(() => null))
    if (typeof change === 'string') return json({ error: 'invalid-body', message: change }, 400)
    const item = db.data.item(userId, org)
    const { resource: row } = await item.read<Row>()
    if (!active(row, org, userId) || !isUser(row)) return missing()
    const stored = typeof row.handle === 'string' ? row.handle : ''
    const typed = change.handle === undefined ? stored : (change.handle ?? '').trim().replace(/^@+/, '')
    const handle = typed || userId
    if (!HANDLE_PATTERN.test(handle)) return json({ error: 'invalid-handle', message: 'A handle is 3–36 letters, digits, underscores or hyphens.' }, 400)
    const key = handle.toLowerCase()
    if (RECORD_ID.test(handle) && key !== userId.toLowerCase())
      return json({ error: 'reserved-handle', message: 'That handle is reserved. Choose another.' }, 400)
    // Only a changed handle is checked, so a save never fails over a collision that predates it.
    if (key !== stored.toLowerCase() && key !== userId.toLowerCase() && await taken(handle))
      return json({ error: 'handle-taken', message: `@${handle} is already taken in your organization.` }, 409)
    if (typeof change.avatar === 'string' && change.avatar && change.avatar !== row.avatar && !ownPhoto(change.avatar, org, userId))
      return json({ error: 'invalid-avatar', message: 'Upload the photo through the avatar API first.' }, 400)

    const next: Row = { ...row, handle }
    for (const field of FIELDS) {
      if (field === 'handle' || !(field in change)) continue
      const value = change[field]
      // A field with no value is absent from the record.
      if (value === null || value === '') delete next[field]
      else next[field] = value
    }
    const now = new Date().toISOString()
    const { _etag, ...saved } = { ...next, updatedAt: now, updatedBy: userId }
    await item.replace(saved, condition(row as Row & { _etag: string }))
    return json({ profile: profileOf(saved) })
  }
}
