import type { Container } from '@azure/cosmos'
import { catalog, type Model } from '@wrightery/models'
import { json, allowed, badBody, condition } from './responses.js'

// Every model and use case comes from the one model catalog (`@wrightery/models`). A model's price fields name their
// unit; its summary and points are the help shown beside each choice. `creditsPerUsd` is what a dollar of a model's
// price costs a member in credits.
export type ModelOption = Omit<Model, 'id' | 'does'> & { model: string }
type UseCase = (typeof catalog.useCases)[number]

const { models, useCases } = catalog
const byId = new Map(models.map(model => [model.id, model]))
const byKey = new Map(useCases.map(useCase => [useCase.key, useCase]))
export const ROOTS = ['platform', 'standard', 'fast']
// Text use cases can follow a root (`@default:<root>`). The roots follow nothing, so a cycle cannot exist.
const TEXT = new Set(['improve', 'translation', 'removeAiTone', 'content', 'title', 'chat', 'artifactGenerate',
  'artifactRunInput', 'vision', 'memory', 'webSearch', 'toolCall'])
// The default roles accepted by text generation endpoints, including the three model roots.
export const textRoles = new Map(useCases.filter(use => TEXT.has(use.key) || ROOTS.includes(use.key))
  .map(use => [use.role ?? use.key.replace(/[A-Z]/g, c => '-' + c.toLowerCase()), use]))
const PICTURES = ['imagePlace', 'imagePeople', 'imageReference']
const follow = (root: string): ModelOption => ({ model: '@default:' + root, name: 'Same as ' + root[0].toUpperCase() + root.slice(1),
  maker: 'Wrightery', summary: `Uses whatever model the ${root[0].toUpperCase() + root.slice(1)} setting uses.` })
const SETTING = 'model-settings'
// A person's own choices: one record each, its id from their user ID, beside the organization's in the same partition.
const MEMBER_SETTING = 'member-model-settings-'
const MAX_MODEL = 200
/** The use cases each person may also choose for themselves (`personal: 1` in the catalog), in the catalog's order. */
export const PERSONAL = useCases.filter(useCase => useCase.personal === 1).map(useCase => useCase.key)
const personal = new Set(PERSONAL)

type Choices = Record<string, string>
// `upgradeOnOwnKey` (a person's row only) is on/off: `1` runs a call on their own provider key one tier up (the
// catalog's `upgrade`), `-1` or absent runs the chosen model.
type Row = { id: string; partitionKey: string; entityName: string; entityType: string; models: Choices; _etag: string
  createdAt: string; createdBy: string; updatedAt?: string; updatedBy?: string; userId?: string; upgradeOnOwnKey?: 1 | -1 }

const option = ({ id, does: _, ...model }: Model): ModelOption => ({ model: id, ...model })
const serves = (id: string | undefined, useCase: UseCase) => !!id && !!byId.get(id)?.does.includes(useCase.needs)

// A choice still offered by its use case, else nothing: a model the catalog dropped runs as if unset.
function offered(choices: Choices, key: string) {
  const value = choices[key]
  return value !== undefined && offers(key, choices).some(o => o.model === value) ? value : undefined
}

// What runs without a choice: the organization's platform model when it can do the work, else the catalog default.
export function defaultModel(key: string, choices: Choices): string {
  const useCase = byKey.get(key)!
  // An implicit platform model must not mask the catalog's search service. Explicit follow choices still work.
  if (key === 'webSearch') return useCase.default
  if (key === 'photo') return offered(choices, 'imagePlace') ?? byKey.get('imagePlace')!.default
  const platform = key === 'platform' ? undefined : offered(choices, 'platform')
  return platform && serves(platform, useCase) ? platform : useCase.default
}

// The models a use case offers: its default first, then every catalog model that does its work, then the roots a text
// use case can follow. A photo is one of the three picture use cases' models, each once.
export function offers(key: string, choices: Choices): ModelOption[] {
  const useCase = byKey.get(key)!
  if (key === 'photo') {
    const ids = [...new Set(PICTURES.map(picture => offered(choices, picture) ?? byKey.get(picture)!.default))]
    return ids.map(id => option(byId.get(id)!))
  }
  const first = key === 'platform' ? useCase.default : defaultModel(key, choices)
  const ids = [first, ...models.filter(model => model.does.includes(useCase.needs)).map(model => model.id)]
  const listed = [...new Set(ids)].map(id => option(byId.get(id)!))
  return TEXT.has(key) ? [...listed, ...ROOTS.map(follow)] : listed
}

// Unavailable models are visible for comparison, but never accepted by applyChange.
export function videoModelView(choices: Choices) {
  const options = offers('video', choices)
  const reference = models.filter(m => m.does.includes('video.reference') && m.unavailable).map(option)
  return { key: 'video', defaultModel: defaultModel('video', choices), options: [...options, ...reference] }
}

export function view(choices: Choices) {
  return { settings: { models: choices }, useCases: useCases.map(({ key }) => key === 'video' ? videoModelView(choices) :
    ({ key, defaultModel: defaultModel(key, choices), options: offers(key, choices) })), creditsPerUsd: catalog.creditsPerUsd }
}

// A change is `{ models: { key: model | null } }`: every key one the caller may set, every model a string or null.
// Returns the choices after the change and the keys it touched.
function changed(current: Choices, body: unknown, may: (key: string) => boolean) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).join() !== 'models') return
  const change = (body as { models: unknown }).models
  if (!change || typeof change !== 'object' || Array.isArray(change)) return
  const next = { ...current }
  for (const [key, value] of Object.entries(change)) {
    if (!may(key)) return
    if (value === null) delete next[key]
    else if (typeof value === 'string' && value.length <= MAX_MODEL) next[key] = value
    else return
  }
  return { next, keys: Object.keys(change) }
}

// The organization's change: every key a use case, every model one of its options. The options of photo and of a text
// use case depend on other choices, so each is checked against the settings after the change.
export function applyChange(current: Choices, body: unknown): Choices | undefined {
  const result = changed(current, body, key => byKey.has(key))
  if (!result) return
  const { next, keys } = result
  for (const key of keys) {
    if (next[key] !== undefined && !offers(key, next).some(o => o.model === next[key] && !o.unavailable)) return
  }
  return next
}

// A person's change: only personal use cases, every model one of the options the organization's settings give it.
export function applyMemberChange(current: Choices, body: unknown, organization: Choices): Choices | undefined {
  const result = changed(current, body, key => personal.has(key))
  if (!result) return
  const { next, keys } = result
  for (const key of keys) {
    if (next[key] !== undefined && !offers(key, organization).some(o => o.model === next[key])) return
  }
  return next
}

async function readRow(settings: Container, organizationId: string) {
  const { resource: row } = await settings.item(SETTING, organizationId).read<Row>()
  if (row && row.id === SETTING && row.partitionKey === organizationId && row.entityName === 'Setting' &&
      row.entityType === 'ModelSettings' && row.models && typeof row.models === 'object') return row
}

/** The organization's choices, only those it made. */
export const readChoices = async (settings: Container, organizationId: string): Promise<Choices> =>
  (await readRow(settings, organizationId))?.models ?? {}

/** The model a use case runs for the organization: its choice while offered, else its default. */
export const modelFor = (key: string, choices: Choices): string => offered(choices, key) ?? defaultModel(key, choices)

/**
 * The model a use case runs for one person: their own choice while the use case is personal and still offers it, else
 * the organization's model.
 */
export function memberModelFor(key: string, own: Choices, organization: Choices): string {
  const value = personal.has(key) ? own[key] : undefined
  return value !== undefined && offers(key, organization).some(o => o.model === value) ? value : modelFor(key, organization)
}

export function searchService(own: Choices, organization: Choices) {
  const selection = memberModelFor('webSearch', own, organization)
  if (!selection.startsWith('@default:')) return selection
  const model = modelFor(selection.slice(9), organization)
  return serves(model, byKey.get('webSearch')!) ? model : defaultModel('webSearch', organization)
}

/**
 * What a person sees: their own choices, and each personal use case with what runs when they choose nothing (the
 * organization's model) and the options the organization's settings give it.
 */
export function memberView(own: Choices, organization: Choices, upgradeOnOwnKey?: 1 | -1) {
  return { settings: { models: own, ...(upgradeOnOwnKey ? { upgradeOnOwnKey } : {}) }, useCases: PERSONAL.map(key =>
    ({ key, defaultModel: modelFor(key, organization), options: offers(key, organization) })), creditsPerUsd: catalog.creditsPerUsd }
}

async function readMemberRow(settings: Container, organizationId: string, userId: string) {
  const id = MEMBER_SETTING + userId
  const { resource: row } = await settings.item(id, organizationId).read<Row>()
  if (row && row.id === id && row.partitionKey === organizationId && row.userId === userId && row.entityName === 'Setting' &&
      row.entityType === 'MemberModelSettings' && row.models && typeof row.models === 'object') return row
}

// Only the use cases still personal: a key the catalog no longer lets a person choose is neither shown nor used.
const ownChoices = (row: Row | undefined): Choices =>
  Object.fromEntries(Object.entries(row?.models ?? {}).filter(([key]) => personal.has(key)))

/** One person's own choices in their organization, only those they made. */
export const readMemberChoices = async (settings: Container, organizationId: string, userId: string): Promise<Choices> =>
  ownChoices(await readMemberRow(settings, organizationId, userId))

const upgradeOf = (row: Row | undefined) => row?.upgradeOnOwnKey === 1 || row?.upgradeOnOwnKey === -1 ? row.upgradeOnOwnKey : undefined

/** Whether a person runs calls on their own provider key one tier up (their `upgradeOnOwnKey` is `1`). */
export const readOwnKeyUpgrade = async (settings: Container, organizationId: string, userId: string): Promise<boolean> =>
  upgradeOf(await readMemberRow(settings, organizationId, userId)) === 1

// A person's change: `{ models?, upgradeOnOwnKey? }`, at least one and nothing else. `models` as applyMemberChange
// takes it; `upgradeOnOwnKey` on/off, `1` or `-1`. The row's values after the change, or nothing when refused.
function memberChange(row: Row | undefined, body: unknown, organization: Choices) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return
  const { models, upgradeOnOwnKey, ...rest } = body as Record<string, unknown>
  if (Object.keys(rest).length || (models === undefined && upgradeOnOwnKey === undefined)) return
  if (upgradeOnOwnKey !== undefined && upgradeOnOwnKey !== 1 && upgradeOnOwnKey !== -1) return
  const next = models === undefined ? ownChoices(row) : applyMemberChange(ownChoices(row), { models }, organization)
  if (!next) return
  const upgrade = upgradeOnOwnKey === undefined ? upgradeOf(row) : upgradeOnOwnKey
  return { models: next, ...(upgrade ? { upgradeOnOwnKey: upgrade } : {}) }
}

export function modelSettings(settings: Container, organizationId: string, userId: string) {
  const item = settings.item(SETTING, organizationId)
  const read = () => readRow(settings, organizationId)
  // The organization's settings are its owner's (owner, 2026-12-26: only a record's owner changes it): everyone in it
  // reads them, only the organization's owner changes them, and `editable` says which.
  return async (request: Request, ownsOrganization: () => boolean) => {
    const answer = (choices: Choices) => json({ ...view(choices), editable: ownsOrganization() ? 1 : -1 })
    if (request.method === 'GET') return answer((await read())?.models ?? {})
    if (request.method !== 'PATCH') return allowed('GET, PATCH')
    if (!ownsOrganization()) return json({ error: 'forbidden' }, 403)
    const row = await read()
    const next = applyChange(row?.models ?? {}, await request.json().catch(() => null))
    if (!next) return badBody()
    const now = new Date().toISOString()
    if (row) {
      await item.replace({ ...row, models: next, updatedAt: now, updatedBy: userId, modifiedBy: userId }, condition(row))
    } else {
      try {
        await settings.items.create({ id: SETTING, partitionKey: organizationId, entityName: 'Setting',
          entityType: 'ModelSettings', models: next, createdAt: now, createdBy: userId, updatedAt: now, updatedBy: userId,
          ownedBy: userId, modifiedBy: userId })
      } catch (error) {
        if ((error as { code?: number }).code === 409) return json({ error: 'conflict' }, 409)
        throw error
      }
    }
    return answer(next)
  }
}

// GET and PATCH /api/v1/me/settings: the caller's own choices. The record's id comes from the authenticated user ID and
// its partition from the authenticated organization, so no request can name another person's record.
export function memberModelSettings(settings: Container, organizationId: string, userId: string) {
  const id = MEMBER_SETTING + userId
  const item = settings.item(id, organizationId)
  return async (request: Request) => {
    if (request.method !== 'GET' && request.method !== 'PATCH') return allowed('GET, PATCH')
    const [row, organization] = await Promise.all([readMemberRow(settings, organizationId, userId),
      readChoices(settings, organizationId)])
    if (request.method === 'GET') return json(memberView(ownChoices(row), organization, upgradeOf(row)))
    const next = memberChange(row, await request.json().catch(() => null), organization)
    if (!next) return badBody()
    const now = new Date().toISOString()
    if (row) {
      await item.replace({ ...row, ...next, updatedAt: now, updatedBy: userId, modifiedBy: userId }, condition(row))
    } else {
      try {
        await settings.items.create({ id, partitionKey: organizationId, entityName: 'Setting', entityType: 'MemberModelSettings',
          userId, ...next, createdAt: now, createdBy: userId, updatedAt: now, updatedBy: userId,
          ownedBy: userId, modifiedBy: userId })
      } catch (error) {
        if ((error as { code?: number }).code === 409) return json({ error: 'conflict' }, 409)
        throw error
      }
    }
    return json(memberView(next.models, organization, next.upgradeOnOwnKey))
  }
}
