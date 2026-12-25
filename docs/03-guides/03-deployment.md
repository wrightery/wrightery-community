# Deployment

A production server runs the same code as your computer. Only the settings change.

## Build and start

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

`pnpm start` runs `server.mjs`, one server for the API and for live dictation's WebSocket. It listens on `127.0.0.1` and the port in `PORT`, 3101 by default. Put a reverse proxy or your platform's ingress in front of it to serve HTTPS.

Browsers open live dictation's WebSocket on the API's own address, `wss://<api>/api/v1/dictation/live`, with no web app in between. The proxy or ingress must pass WebSocket upgrades on that path and keep a connection open for at least 2 minutes, and the API's address must be reachable from members' browsers.

## Settings

Use `.env.production.container.example` as the list of settings to inject. The development launcher never reads it. Set:

- `WRIGHTERY_PROFILE=production` and `NODE_ENV=production`.
- A database account whose name ends in `-prod`, with its own encryption key.
- The same `WRIGHTERY_ORGANIZATION` that `setup.mjs` bound the installation to.

## More than one server

You can run several copies for more traffic. They must all use the same database containers, so they share the organization binding and every key. A copy pointed at a different organization refuses to serve.

## Check what is running

`GET /api/version` returns the build:

```json
{ "version": "1.2612.22183000", "sha": "8187de1", "buildId": "1.2612.22183000+8187de1", "builtAt": "2026-12-22T18:30:00.000Z" }
```

A `-dirty` suffix on `sha` means the build had uncommitted changes.
