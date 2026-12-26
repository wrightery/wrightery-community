# Configuration

Wrightery reads its settings from the server environment. During development they come from `.env.development.local`. In production, inject them at deployment. Never put live credentials in source control or in anything sent to a browser.

## Settings

| Setting | Value |
| --- | --- |
| `PORT` | Port to listen on. Defaults to 3101 |
| `WRIGHTERY_PROFILE` | `development` on your computer, `production` only on the production deployment |
| `DATABASE_URI` | Azure Cosmos DB endpoint. The account name must end in `-dev` for development or `-prod` for production |
| `DATABASE_KEY` | Key for that account |
| `DATABASE_ID` | Database name |
| `DATABASE_CONTAINER_ID_FOR_DATA` | Container for records, partitioned by `/partitionKey` |
| `DATABASE_CONTAINER_ID_FOR_SETTINGS` | A separate container for keys and settings, also partitioned by `/partitionKey` |
| `ENCRYPTION_KEY` | Base64-encoded 32-byte key that encrypts stored API keys |
| `WRIGHTERY_ORGANIZATION` | The organization's lowercase UUID as a JSON string, quotes included, for example `'"<organization-uuid>"'` |
| `WRIGHTERY_AUTH_PROVIDERS` | Optional JSON object that maps each `clerk:<app>:<issuer>` provider to its `<app>` value. Every entry must name the same application. Leave it out to turn application sign-in off |
| `CLERK_JWT_KEY` | Clerk's public key in PEM format |
| `CLERK_ISSUER` | The exact Clerk issuer |
| `CLERK_AUTHORIZED_PARTIES` | Comma-separated web origins allowed to send sessions |
| `STORAGE_PUBLIC_CONTAINER` | Optional. The public container of the storage account (`STORAGE_URI`, `STORAGE_KEY`) where photos of people and agents live; without it there are no photo uploads |
| `MODEL_GATEWAY_KEY` | Key for the model gateway every model is called through. Without it, dictation answers 503 and live dictation 409 |
| `MODEL_GATEWAY_URL` | The gateway's OpenRouter-compatible endpoint. Defaults to `https://openrouter.ai/api/v1` |
| `MODEL_GATEWAY_REALTIME_URL` | The gateway's realtime WebSocket endpoint for live dictation, `wss://`. Defaults to OpenRouter's `wss://openrouter.ai/api/alpha/realtime` when the gateway is OpenRouter |
| `ORGANIZATION_IDS_FOR_PUBLISH` | Comma-separated organizations allowed to list public cards on their registered domains. Empty grants none |
| `WRIGHTERY_DEV_SETTINGS` | Development only. A file that supplies the six database and encryption settings |

## Profiles keep environments apart

The profile and the database account must agree. A `development` profile only connects to an account ending in `-dev`. A `production` profile only connects to one ending in `-prod`, and only when `NODE_ENV` is `production`. Any mismatch stops the server before it touches data.

> [!WARNING]
> Use separate database accounts and encryption keys for development and production. A key encrypted in one environment cannot be read in the other.
