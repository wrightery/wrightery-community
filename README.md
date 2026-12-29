# Wrightery Community Edition

Wrightery is an AI agent platform for teams. This development preview serves one organization per installation. It supports session identity, member access and private agent drafts. Agent execution is still under development.

The user manual is in [docs/](docs/) and is served at `/docs` by the running server, in English and Simplified Chinese. It is rendered by the shared [document library](packages/docs/README.md).

## Short video projects

Use API 0.51.0 or later in both the producer and the Wrightery Task Worker. A new vertical short sends `direction.shortForm: 1` and `format: 0`. Its duration target uses the existing codes 0 through 6. Validate the full timeline, including trimmed sections, against 180 seconds and allow up to 60 shots of one to five seconds each. This leaves room for varied timing even at three minutes. Longer projects retain their existing section workflow.

API 0.49.2 adds Template works. Member requests to GET /api/v1/works/{id}/template read the applied snapshot or list choices using list=mine or list=shared, q and after. PUT applies a templateId or clears it with null. On a template owned by an App Organization administrator, PUT with share and version releases the saved text within that app. Draft edits remain private. Videos retain the template version with each proposal. A render task rejected before execution for a missing worker handler reports status -2. The owner acknowledges with failedJobId at the render endpoint to close the job and release its hold.

Short video chat planning estimates duration from content if no target was chosen. Omit duration on a new short until the creator chooses a length. The chat request can include `planning` with mode `fill`, `storyboard` or `chat`. Supply the current revision, brief and duration together for an unsaved form, using strings and an empty duration for an unset target. An explicit `seconds` string overrides the preset. Fill preserves the saved timeline and adds only new shots. The API validates the shot count and timing before offering Apply.

The video conversation streams previews. Only a validated proposal can be applied. Save its timeline and duration together with the current revision. The API holds Wrightery credits until a usable video reply is prepared and releases the hold on failed search or invalid edits. Providers may still bill calls made with personal keys.

## Local startup

Use Node.js 24.16+ and pnpm 10.30.3. For a fresh checkout, copy [.env.development.local.example](.env.development.local.example) to `.env.development.local` and fill in the settings below. Keep this file private. Set `WRIGHTERY_DEV_SETTINGS` to a trusted local environment file if the six database and encryption settings are maintained separately. The launcher reads only those fields from that file.

Run `./run-dev.sh` or `pnpm dev`. Both bind to loopback. Check the [running build](http://127.0.0.1:3101/api/version). The version endpoint works before database setup. An explicit `--port` or `-p` wins over process `PORT`, then file `PORT`, then 3101. Running `PORT=3200 ./run-dev.sh` leaves the file unchanged. An occupied port never authorizes stopping another process.

Use [.env.production.container.example](.env.production.container.example) as a template for production injection. The dev launcher never loads the production template. Keep live secrets out of git. `ORGANIZATION_IDS_FOR_PUBLISH` is the comma-separated set of organizations allowed to list public cards on their registered domains. An empty setting grants no publication rights.

## Server configuration

Use Node.js 24.16+ and pnpm 10.30.3. Run `pnpm install --frozen-lockfile` and `pnpm test`. Supply settings through the server environment. Keep credentials out of source control and browser bundles.

| Setting | Value |
|---|---|
| `WRIGHTERY_PROFILE` | `development` on localhost, `production` only on the production deployment |
| `DATABASE_URI`, `DATABASE_KEY`, `DATABASE_ID` | Remote Azure Cosmos DB endpoint, key and database name. Account names end in `-dev` or `-prod` to match the profile |
| `DATABASE_CONTAINER_ID_FOR_DATA`, `DATABASE_CONTAINER_ID_FOR_SETTINGS` | Separate containers, each partitioned by `/partitionKey` |
| `ENCRYPTION_KEY` | Base64 encoded 32-byte key for the environment's encrypted API key records |
| `WRIGHTERY_ORGANIZATION` | One lowercase organization UUID encoded as a JSON string, including the double quotes |
| `WRIGHTERY_AUTH_PROVIDERS` | Optional JSON object mapping each exact `clerk:<app>:<issuer>` provider to its `<app>` value. All entries must name one application. Omit to disable application sign-in |
| `CLERK_JWT_KEY`, `CLERK_ISSUER`, `CLERK_AUTHORIZED_PARTIES` | Clerk public PEM, exact issuer and comma-separated frontend origins for the session endpoint |

This preview requires an existing organization, member and API key in the remote database. On a dedicated installation, run `pnpm build:api` and then `node setup.mjs` with the settings exported. Setup creates a permanent singleton in the settings container. All replicas must share these containers. A different organization or missing binding fails closed. Keep the development and production accounts separate.

Run `pnpm dev`. [Session identity](http://127.0.0.1:3101/api/me) accepts a Clerk session bearer or session cookie and returns the Clerk subject. [Platform identity](http://127.0.0.1:3101/api/v1/me) requires a user API key as a Bearer credential and returns the organization and member IDs.

An application server verifies the sign-in and email, then calls `POST /api/v1/members` with its Admin organization key and `{ externalId, authProvider, email }`. This resolves an existing member or claims an invitation for this application. An uninvited person gets 403. Call `POST /api/v1/users/{userId}/api-key` with the same server credential to create or reuse a member key. Keep that key on the server. Use it for `GET /api/v1/me/members` and the member's own `GET /api/v1/users/{userId}/api-key` status check. The read-only connection check at `GET /api/v1/me/secrets/openai` accepts only a user key and returns configuration status. It makes no model request.

| Agent operation | Path |
|---|---|
| List with optional `q`, `limit`, `after` or create with `name` and optional `instructions` | GET or POST `/api/v1/me/agents` |
| Read, update supplied fields or delete | GET, PUT or DELETE `/api/v1/me/agents/{id}` |

Drafts use the user key's member or, for the organization key, the organization's owner. Each operation checks the current actor. There is no local persistence or fallback.

## Verify and package

Run `pnpm typecheck` and `pnpm build`. With development database settings exported, run `TEST_REMOTE=1 pnpm test` to exercise drafts, invitation claims, role checks and roster paging in isolated development partitions. Test credentials are synthetic. The suite removes its test rows on completion.

Run `pnpm pack:api` to build the [shared API](packages/api/README.md) and create a local archive without publishing.
