# @wrightery/models

The one model catalog every Wrightery edition and app reads. `models.json` lists every model an installation can use and every use case:

- each model's gateway ID, maker, the kinds of work it can do (`does`), its live variant when it has one (`live`, a model that writes the words while the person speaks, offered by no use case), its price in USD (a field per unit, such as `usdPerMinute`; text models also `usdPerMillionCachedInput` when cached prompt tokens cost less), a one-line `summary` and the `points` a settings page shows in its help, and `upgrade`, the same maker's model one tier up (GPT-6.1 Terra → GPT-6.2 Sol → GPT-6.3 Astra; Claude Sonnet → Opus → Fable), which a call on the payer's own provider key runs when they turned that on;
- each use case's key, its title, label and help line for a settings page, the work its models must do (`needs`), its default, and `personal: 1` when each person may also choose their own model for it (dictation and web search).
- the groups a settings page shows, in order, and `creditsPerUsd`, what a dollar of a model's price costs a member in credits.

The settings API (`@wrightery/api`) offers each use case's models from it, and the shared settings page shows its names and help. Add a model or a use case by editing `models.json`. Nothing else changes.

```ts
import { catalog, findModel, findUseCase, upgradeFor } from '@wrightery/models'
```
