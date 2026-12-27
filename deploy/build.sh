#!/bin/bash
set -euo pipefail
umask 022
[[ $(id -un) == nutshell-build && $PWD =~ ^/opt/nutshell/releases/\.build- && $(uname -m) == aarch64 ]]
tar --no-same-owner -xf "$1"
cp deploy/empty-seed.ts packages/server/src/local-fixtures.ts
export PATH=/usr/local/bin:/usr/bin:/bin HOME=/var/lib/nutshell-build
export NUTSHELL_MODE=live NUTSHELL_DEPLOYMENT=hosted NUTSHELL_ORIGIN=https://nutshelldev.com
export NEXT_TELEMETRY_DISABLED=1 NODE_OPTIONS=--max-old-space-size=4096 RAYON_NUM_THREADS=2
[[ $(pnpm --version) == 11.25.0 && $(node -p 'process.arch') == arm64 ]]
pnpm install --frozen-lockfile
(cd packages/server && node --input-type=module -e '
  import sharp from "sharp";
  await sharp({create:{width:2,height:2,channels:3,background:"red"}}).webp().toBuffer();
')
export NODE_ENV=production
pnpm --filter @nutshell/web build
test -s apps/web/.next/BUILD_ID
