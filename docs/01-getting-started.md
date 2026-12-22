# Getting started

This page takes you from a fresh checkout to a running server on your computer.

## What you need

- Node.js 24.16 or later and pnpm 10.30.3.
- An Azure Cosmos DB account for development. Wrightery keeps no data on your computer, so even local runs use a remote database.
- A Clerk application, if members will sign in.

## 1. Get the code

```bash
git clone https://github.com/wrightery/wrightery-community.git
cd wrightery-community
pnpm install --frozen-lockfile
```

## 2. Add your settings

Copy `.env.development.local.example` to `.env.development.local` and fill in the values. [Configuration](02-configuration.md) explains each one. Git ignores this file. Keep it private.

> [!TIP]
> If you keep the database and encryption settings somewhere else, set `WRIGHTERY_DEV_SETTINGS` to that file. The launcher reads only those six values from it.

## 3. Bind the installation to your organization

Community serves exactly one organization. The organization, a member and an API key must already exist in the database. With your settings exported, run:

```bash
pnpm build:api
node setup.mjs
```

Setup writes a permanent binding to the settings container. Every copy of the server must use the same containers. A different organization or a missing binding stops the server from answering requests.

## 4. Start the server

```bash
pnpm dev
```

The server listens on `127.0.0.1`, port 3101. Open the [version endpoint](http://127.0.0.1:3101/api/version) to check it. It answers even before the database is set up. This manual is served at `/docs`.

The port comes from the first of these that is set: `--port` or `-p` on the command line, `PORT` in the environment, `PORT` in the settings file, then 3101. A port that is already in use never makes the launcher stop the other program.

## 5. Check your access

Call `GET /api/v1/me` with a member's key. It returns the organization and member IDs.

```bash
curl -H "Authorization: Bearer $WRIGHTERY_USER_KEY" http://127.0.0.1:3101/api/v1/me
```

## Run the tests

```bash
pnpm test
```

With development database settings exported, `TEST_REMOTE=1 pnpm test` also checks drafts, invitation claims, roles and paging against the database. Those tests use their own partitions and remove their rows when they finish.
