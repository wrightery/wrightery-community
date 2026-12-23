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
const PICTURES = ['imagePlace', 'imagePeople', 'imageReference']
const follow = (root: string): ModelOption => ({ model: '@default:' + root, name: 'Same as ' + root[0].toUpperCase() + root.slice(1),
  maker: 'Wrightery', summary: `Uses whatever model the ${root[0].toUpperCase() + root.slice(1)} setting uses.` })
const SETTING = 'model-settings'
const MAX_MODEL = 200

type Choices = Record<string, string>
type Row = { id: string; partitionKey: string; entityName: string; entityType: string; models: Choices; _etag: string
  createdAt: string; createdBy: string; updatedAt?: string; updatedBy?: string }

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

export function view(choices: Choices) {
  return { settings: { models: choices }, useCases: useCases.map(({ key }) =>
    ({ key, defaultModel: defaultModel(key, choices), options: offers(key, choices) })), creditsPerUsd: catalog.creditsPerUsd }
}

// A change is `{ models: { key: model | null } }`: every key a use case, every model one of its options. The options of
// photo and of a text use case depend on other choices, so each is checked against the settings after the change.
export function applyChange(current: Choices, body: unknown): Choices | undefined {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).join() !== 'models') return
  const change = (body as { models: unknown }).models
  if (!change || typeof change !== 'object' || Array.isArray(change)) return
  const next = { ...current }
  for (const [key, value] of Object.entries(change)) {
    if (!byKey.has(key)) return
    if (value === null) delete next[key]
    else if (typeof value === 'string' && value.length <= MAX_MODEL) next[key] = value
    else return
  }
  for (const key of Object.keys(change)) {
    if (next[key] !== undefined && !offers(key, next).some(o => o.model === next[key])) return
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

export function modelSettings(settings: Container, organizationId: string, userId: string) {
  const item = settings.item(SETTING, organizationId)
  const read = () => readRow(settings, organizationId)
  return async (request: Request, admin: () => Promise<boolean>) => {
    if (request.method === 'GET') return json(view((await read())?.models ?? {}))
    if (request.method !== 'PATCH') return allowed('GET, PATCH')
    if (!await admin()) return json({ error: 'forbidden' }, 403)
    const row = await read()
    const next = applyChange(row?.models ?? {}, await request.json().catch(() => null))
    if (!next) return badBody()
    const now = new Date().toISOString()
    if (row) {
      await item.replace({ ...row, models: next, updatedAt: now, updatedBy: userId }, condition(row))
    } else {
      try {
        await settings.items.create({ id: SETTING, partitionKey: organizationId, entityName: 'Setting',
          entityType: 'ModelSettings', models: next, createdAt: now, createdBy: userId, updatedAt: now, updatedBy: userId })
      } catch (error) {
        if ((error as { code?: number }).code === 409) return json({ error: 'conflict' }, 409)
        throw error
      }
    }
    return json(view(next))
  }
}
