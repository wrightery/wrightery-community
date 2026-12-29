# @wrightery/models

The one model catalog every Wrightery edition and app reads. `models.json` lists every model an installation can use and every use case:

- each model's gateway ID, maker, the kinds of work it can do (`does`), its live variant when it has one (`live`, a model that writes the words while the person speaks, offered by no use case), its price in USD (a field per unit, such as `usdPerMinute`; text models also `usdPerMillionCachedInput` when cached prompt tokens cost less), a one-line `summary` and the `points` a settings page shows in its help, and `upgrade`, the same maker's model one tier up (GPT-6.1 Terra → GPT-6.2 Sol → GPT-6.3 Astra; Claude Sonnet → Opus → Fable), which a call on the payer's own provider key runs when they turned that on;
- each use case's key, its title, label and help line for a settings page, the work its models must do (`needs`), its default, and `personal: 1` when each person may also choose their own model for it (dictation and web search).
- the groups a settings page shows, in order, and `creditsPerUsd`, what a dollar of a model's price costs a member in credits.

The settings API (`@wrightery/api`) offers each use case's models from it, and the shared settings page shows its names and help. Add a model or a use case by editing `models.json`. Nothing else changes.

```ts
import { catalog, findModel, findUseCase, upgradeFor } from '@wrightery/models'
```

## Video models

The video selector and rendering worker use the same catalog. For a text-to-video generator, include `video.generate`, the reference `usdPerSecond` at the chosen source resolution, and a `video` profile. Its `seconds` is the source clip length before trimming. The format codes are 0 for portrait, 1 for landscape and 2 for square. Audio uses 1 for supported and -1 for silent. List provider resolutions separately in the comparison notes.

Compare the catalog with [OpenRouter’s video models](https://openrouter.ai/api/v1/videos/models) and provider availability before enabling new choices. Set `unavailable` to an explanation for a temporary outage. Models requiring separate media inputs use `video.reference` and an explanation. Retired IDs use `video.legacy`. Neither group can be selected for a text storyboard. The app converts the rate with `creditsPerUsd` and shows reference prices separately from the saved render estimate.

## Video narration

The organization’s `audio` choice supplies the default spoken voice model. A per-video `voiceModel` overrides it. A model eligible for video narration has `audio.speak`, a price in `usdPerThousandCharacters` and a pair of preset IDs in `narrators`. Verify these against [OpenRouter speech models](https://openrouter.ai/api/v1/audio/speech/models). The video worker uses PCM for HeyGen and MP3 for the other listed narration providers. The local Kokoro preview belongs to the video editor only.
