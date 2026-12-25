# @wrightery/api

Shared server API for Wrightery, an AI agent platform for teams. Requires Node 24.16+, Clerk for browser sessions and remote Azure Cosmos DB for API credentials and drafts.

| Entry | Responsibility |
|---|---|
| `@wrightery/api` | API key checks, installation binding, member sign-in, keys, roster and drafts |
| `@wrightery/api/next` | Next.js handlers and Clerk session identity |
| `@wrightery/api/testing` | Generated credentials, contract checks and development-only integration fixtures |

Mount `createNextHandlers()` at `app/api/v1/[...path]/route.ts` and `sessionResponse` as GET at `app/api/me/route.ts`. Use the Node runtime. Start the host with `startServer` from `@wrightery/api/server`, given the same `configKey` and `open`, in a `server.ts` or `server.mjs` entry: it serves the Next.js app and the live dictation WebSocket, which Next.js cannot accept, on one port. `dev.mjs` runs that entry in development mode, with hot reload. The host extension is `open(input, db)`. Return a resolver that verifies the complete bearer token for each request. Keep credentials and settings on the server. Never log bearer values.

Run `bindInstallation(organizationId, connect(), true)` once during explicit setup on a dedicated installation. Ordinary requests require an existing binding. Supply a single UUID encoded as JSON in `WRIGHTERY_ORGANIZATION`. See the Community README for the remote environment settings.

The 0.4 server API checks live Admin roles before member sign-in or key issuance. Configure trusted sign-ins with an exact provider map. The shared membership functions operate within one partition. Pass application configuration only from trusted server settings.

Version 0.6.1 adds owner-scoped work pages, profile and credit reads, full-text public library search and ordered chapter references. The integration tests use fresh partitions on the remote development database. Enable them with `TEST_REMOTE=1` and `WRIGHTERY_PROFILE=development` after loading development settings.

Version 0.7.1 adds owner-only Markdown drafts, inline brief slots, article metadata and member conversations. Bind the PATCH method alongside GET, POST, PUT and DELETE. Historical works require a separate conversion. The draft API rejects incompatible records without replacing them.

Version 0.20.0 adds one published work for a site's reading page, `GET /api/published/{key}` by id or slug, and its pictures, `GET /api/published/{id}/images/{filename}`, which answers with a short-lived signed redirect. Both take the site's organization key and `site` and apply the library's rules. Library cards for Posts carry an `excerpt`. Mount `app/api/published/[...path]/route.ts` beside `app/api/published/route.ts`. Pictures need the private storage settings (`STORAGE_URI`, `STORAGE_KEY`, `STORAGE_PRIVATE_CONTAINER`); without them a picture answers 503.

Version 0.21.0 adds Commands and Roles (API 10). A Command is something a member asks the team to do from a conversation's "/" menu: `Prompt` (an agent does it from a task prompt per kind of work, its answer applied as the `apply` code says), `WebApi`, `Database` or `SendEmail` (a run of one Capability of that kind). A Role holds commands (`commandIds`, in menu order); a common Role (0.22.0) is held by every agent of the organization. Both are the organization's: every member reads them, their owner or a manager changes them. `GET`, `POST /api/v1/commands`, `GET`, `PUT`, `DELETE /api/v1/commands/{id}`, `GET /api/v1/commands/options`, and the same for `/api/v1/roles` (no options; DELETE retires a role someone holds). A command's name is unique (409 `name-taken`), and what a command or role refers to must be the organization's (400 `invalid-reference`).

Version 0.21.1 protects the Admin role: it keeps its name and is never retired or deleted (409 `built-in-role`), and no other role may be named Admin in any letter case (409 `reserved-name`). A capability or context a save adds to a command must be one the saving member reaches (their own, or any for a manager), as an agent's references are; one already there stays. Roles in the garbage bin are left out.

Version 0.22.0 renames a role's `base` to `common` (`1`, or `-1` and absent): every agent of the organization holds a common role, and an organization may have several. Only an application's own organization has common roles, and only its owner and Admins make a role common or change or retire one (403 `common-not-allowed`). `GET /api/v1/roles/options` answers `canSetCommon` (`1` or `-1`) for the caller. A host that passes an `Extension` says whether the organization is an application's own with `applicationOrganization`; without an extension it is. A User record may also list linked sign-ins, `signIns: [{ authProvider, externalId }]`, matched exactly like its own identity and never by email. Of the accounts a sign-in finds, a usable one answers before a disabled one, two usable ones are ambiguous, and `findAccount` reports `usable` so a host choosing among organizations can prefer it. Key issuance, profile reads and a member key's application count the linked sign-ins as the member's own.
