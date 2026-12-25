import data from './models.json' with { type: 'json' }

/** The price fields a model can have, each named by its unit, in USD. */
export const PRICE_FIELDS = ['usdPerMillionInput', 'usdPerMillionCachedInput', 'usdPerMillionOutput', 'usdPerImage', 'usdPerMinute', 'usdPerSecond',
  'usdPerThousandCharacters', 'usdPerCall'] as const
export type PriceField = (typeof PRICE_FIELDS)[number]

/**
 * One model: its gateway ID, the work it can do (`does`), what it is good at in plain words (`summary`, `points`) and
 * its price. `live` names the model's live variant, which writes the words while the person speaks: its own catalog
 * entry, with its own price, that does `audio.transcribe.live` and so is offered by no use case.
 */
export type Model = { id: string; name: string; maker: string; summary: string; points?: string[]; does: string[]
  live?: string } & Partial<Record<PriceField, number>>

/**
 * One use case: what a settings page calls it (`title`, `label`, `help`), the work its models must do (`needs`) and
 * its default. `personal` is on/off: `1` when each person may also choose their own model for it, absent or `-1` when
 * only the organization chooses. `role` is the serving Platform's name for a text use case.
 */
export type UseCase = { key: string; title: string; label: string; help: string; needs: string; default: string
  personal?: 1 | -1; role?: string }

/** A settings page's section: its use cases, in order. */
export type UseCaseGroup = { key: string; title: string; useCases: string[] }

/** The whole catalog. `creditsPerUsd` is what a dollar of a model's price costs a member in credits. */
export type Catalog = { creditsPerUsd: number; groups: UseCaseGroup[]; useCases: UseCase[]; models: Model[] }

/** The one model catalog (models.json). Adding a model or a use case is an edit of that file. */
export const catalog = data as unknown as Catalog

const models = new Map(catalog.models.map(model => [model.id, model]))
const useCases = new Map(catalog.useCases.map(useCase => [useCase.key, useCase]))
export const findModel = (id: string): Model | undefined => models.get(id)
export const findUseCase = (key: string): UseCase | undefined => useCases.get(key)
