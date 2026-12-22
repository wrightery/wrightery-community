# @wrightery/api

Shared server code for Wrightery, an AI agent platform for teams. This ESM package requires Node.js 24.16 or later. Its runtime uses built-in modules only.

| Import | Purpose |
|---|---|
| `@wrightery/api` | Request handling, credential checks, single-organization configuration and local storage |
| `@wrightery/api/next` | Route handlers for the Next.js Node.js runtime |
| `@wrightery/api/testing` | Test credentials and the shared behavioral contract |

## Mount the API

Place this entry in `app/api/v1/[...path]/route.ts`.

```ts
import { createNextHandlers } from '@wrightery/api/next'

export const runtime = 'nodejs'
export const { GET, POST, PUT, DELETE } = createNextHandlers()
```

Configure `WRIGHTERY_ORGANIZATION` on the server with one organization ID and a list of members. See the application README for local setup. The adapter reads settings once on the first successful request. Restart to reload credentials.

A host can supply `{ configKey, open }` to select a different server configuration provider. The provider receives parsed settings and the data directory and returns a resolver. Resolve only verified credentials. Request fields must never grant access to another member's records.

## Extend the package

Add shared operations, validation and access checks in this package. Update `checkApi` alongside them so every host can exercise the same contract. Keep test helpers out of runtime imports. Types ship with each entry point.
