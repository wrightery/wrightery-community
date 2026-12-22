#!/usr/bin/env bash
set -eu
cd -- "$(dirname -- "$0")"
if [ ! -x node_modules/.bin/next ] || [ ! -f node_modules/@wrightery/api/dev.mjs ]; then
  pnpm install --frozen-lockfile
fi
pnpm build:api
exec node node_modules/@wrightery/api/dev.mjs 3101 WRIGHTERY_ORGANIZATION "$@"
