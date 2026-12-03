#!/usr/bin/env bash
# Finish a core's dist directory after cores/<core>/build.sh links it:
# build the .wasm's SHA-256 into the loader (see frontend/check-wasm.js),
# and write SHA256SUMS.
#
#   frontend/finish-dist.sh DIST_DIR CORE
set -euo pipefail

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

(cd "$DIST" && sha256sum "${CORE}_core.mjs" "${CORE}_core.wasm" > SHA256SUMS && cat SHA256SUMS)
