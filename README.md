# Wrightery Community Edition

Wrightery is an AI agent platform for teams. This initial TypeScript API runs in Next.js and serves one organization per installation. Each member manages a private set of agents. The current milestone covers identity and agent records. It does not run models or tasks.

## Run locally

Use Node.js 24.16+ and pnpm 10.30.3. The server listens on loopback. In one shell, generate a local credential, install the locked dependencies and run the tests.

```sh
export TOKEN="$(node -p "require('node:crypto').randomBytes(32).toString('hex')")"
export WRIGHTERY_ORGANIZATION="{\"organizationId\":\"example\",\"members\":[{\"userId\":\"alice\",\"token\":\"$TOKEN\"}]}"
pnpm install --frozen-lockfile
pnpm test
pnpm dev
```

Open [the local API](http://127.0.0.1:3101/api/v1/me) with an HTTP client and send the generated token as a Bearer credential. A browser without the header receives 401. To try it from another terminal, keep the same environment available to the client.

| Path | Operation |
|---|---|
| `GET /api/v1/me` | Return the authenticated organization and user IDs |
| `GET /api/v1/me/agents` | List your agents with optional `q`, `limit` (1–100) and `after` cursor |
| `POST /api/v1/me/agents` | Create an agent with a name and optional instructions |
| `GET /api/v1/me/agents/{id}` | Read your agent |
| `PUT /api/v1/me/agents/{id}` | Update the supplied name or instructions |
| `DELETE /api/v1/me/agents/{id}` | Delete your agent and return 204 |

Example creation body

```json
{"name":"Editor","instructions":"Review a draft for clarity."}
```

Keep credentials on the server. Use unique random tokens for local development. The first request binds the SQLite database in `.data` (or `WRIGHTERY_DATA_DIR`) to the configured organization. A different organization cannot reopen that database. Missing or invalid installation settings return 503. Use persistent local disk. This prototype uses static development credentials and synchronous SQLite and is intended for local evaluation.

## Develop the shared API

`packages/api` owns the handlers, request validation, storage and reusable contract tests. The Next.js route supplies the single organization. Use `pnpm typecheck`, `pnpm build` and `pnpm start` to check the production build. Restart the dev command after changing the shared package.

## Package the server API

Run `pnpm pack:api` from this repository to build the [shared npm package](packages/api/README.md) and create a versioned archive. This command performs no publication. A separate Node.js project can install the archive with `npm install ./wrightery-api-0.2.0.tgz`. Keep the web host thin and implement shared operations and their contract checks in the package.
