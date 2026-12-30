import data from './models.json' with { type: 'json' }

/** The price fields a model can have, each named by its unit, in USD. */
export const PRICE_FIELDS = ['usdPerMillionInput', 'usdPerMillionCachedInput', 'usdPerMillionOutput', 'usdPerImage', 'usdPerMinute', 'usdPerSecond',
  'usdPerThousandCharacters', 'usdPerCall'] as const
export type PriceField = (typeof PRICE_FIELDS)[number]

/**
 * One model: its gateway ID, the work it can do (`does`), what it is good at in plain words (`summary`, `points`) and
 * its price. `live` names the model's live variant, which writes the words while the person speaks: its own catalog
 * entry, with its own price, that does `audio.transcribe.live` and so is offered by no use case. `upgrade` names the
 * same maker's model one tier up, which a call on the payer's own provider key runs instead when the payer turned
 * that on (their settings' `upgradeOnOwnKey`); the top model of a maker has none.
 */
export type Model = { id: string; name: string; maker: string; summary: string; points?: string[]; does: string[]
  narrators?: [string, string]
  /** `frames` is on/off: 1 when a shot can start from a keyframe image (OpenRouter `frame_images`, `first_frame`). */
  video?: { seconds: number; resolution: string; formats: number[]; audio: 1 | -1; frames?: 1 | -1 }
  unavailable?: string; usdPerMegapixelSecond?: [number, number]
  live?: string; upgrade?: string } & Partial<Record<PriceField, number>>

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

/**
 * The model one tier up from `id` (its `upgrade`) when that model is the same maker's (its ID's provider prefix) and
 * does `work`, else nothing: what a call on the payer's own key runs when they turned the upgrade on.
 */
export function upgradeFor(id: string, work: string): string | undefined {
  const target = models.get(id)?.upgrade
  const spec = target ? models.get(target) : undefined
  return spec && spec.id.split('/')[0] === id.split('/')[0] && spec.does.includes(work) ? spec.id : undefined
}
