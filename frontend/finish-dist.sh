#!/usr/bin/env bash
# Finish a core's dist directory after cores/<core>/build.sh links it:
# build the .wasm's SHA-256 into the loader (see frontend/check-wasm.js),
# add the JavaScript wrapper (libretro-core.js)
# and this repository's license (LICENSE, which covers the wrapper and the frontend),
# and write SHA256SUMS (of the loader, the .wasm, and the wrapper).
#
#   frontend/finish-dist.sh DIST_DIR CORE
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIST="$1"
CORE="$2"
MJS="$DIST/${CORE}_core.mjs"
WASM="$DIST/${CORE}_core.wasm"

if [ "$(grep -o '@WASM_SHA256@' "$MJS" | wc -l)" -ne 1 ]; then
  echo "$MJS: expected the placeholder @WASM_SHA256@ exactly once" >&2
  exit 1
fi
SHA256="$(sha256sum "$WASM" | cut -d' ' -f1)"
sed "s/@WASM_SHA256@/$SHA256/" "$MJS" > "$MJS.tmp"
mv "$MJS.tmp" "$MJS"

cp "$ROOT/frontend/libretro-core.js" "$ROOT/LICENSE" "$DIST/"

(cd "$DIST" && sha256sum "${CORE}_core.mjs" "${CORE}_core.wasm" libretro-core.js > SHA256SUMS \
  && cat SHA256SUMS)
