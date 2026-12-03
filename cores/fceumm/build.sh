#!/usr/bin/env bash
# Build the FCEUmm libretro core as a standalone WebAssembly module
# with frontend/frontend.c (no RetroArch).
#
#   cores/fceumm/build.sh [DIST_DIR]      (default: dist/fceumm)
#
# Writes DIST_DIR/fceumm_core.mjs
# (ES module, default export: the module factory),
# fceumm_core.wasm, LICENSE.fceumm (FCEUmm's license, the GNU GPL v2,
# which must accompany any distribution of the binaries),
# fceumm-src.tar.gz (FCEUmm's source at the pinned commit,
# to go with the binaries as the GPL asks),
# libretro-core.js and LICENSE (the JavaScript wrapper and its license),
# and SHA256SUMS (of the binaries and the wrapper). Tools and sources are cached in build/
# (override with LIBRETRO_WASM_CACHE).
set -euo pipefail

EMSDK_VERSION=6.0.11
FCEUMM_REPO=https://github.com/libretro/libretro-fceumm
FCEUMM_COMMIT=fb919fb6fa881aaa6279b765d480220579e5c606

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
C="${LIBRETRO_WASM_CACHE:-$ROOT/build}"
DIST="$(mkdir -p "${1:-$ROOT/dist/fceumm}" && cd "${1:-$ROOT/dist/fceumm}" && pwd)"
mkdir -p "$C"

if [ ! -d "$C/emsdk/.git" ]; then git clone -q https://github.com/emscripten-core/emsdk.git "$C/emsdk"; fi
"$C/emsdk/emsdk" install "$EMSDK_VERSION" >/dev/null
"$C/emsdk/emsdk" activate "$EMSDK_VERSION" >/dev/null
# shellcheck disable=SC1091
source "$C/emsdk/emsdk_env.sh" >/dev/null 2>&1

if [ ! -d "$C/fceumm/.git" ]; then git clone -q "$FCEUMM_REPO" "$C/fceumm"; fi
git -C "$C/fceumm" fetch -q origin "$FCEUMM_COMMIT" || true
git -C "$C/fceumm" checkout -q "$FCEUMM_COMMIT"
# "platform=emscripten" leaves out the libretro-common files
# a frontend like RetroArch would supply (file streams, strlcpy, ...),
# and archives the rest. STATIC_LINKING=0 keeps them in,
# and SHARED=-r links everything into one relocatable wasm object.
emmake make -C "$C/fceumm" -f Makefile.libretro platform=emscripten \
  STATIC_LINKING=0 SHARED=-r -j"$(nproc)" >/dev/null
cp "$C/fceumm/fceumm_libretro_emscripten.bc" "$C/fceumm_core.o"
emcc -O3 -c "$ROOT/frontend/frontend.c" -I "$C/fceumm/src/drivers/libretro/libretro-common/include" \
  -o "$C/frontend-fceumm.o"
EXPORTS="[$(sed 's/.*/"&"/' "$ROOT/frontend/exports.txt" | paste -sd,)]"
emcc -O3 "$C/frontend-fceumm.o" "$C/fceumm_core.o" \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createCore \
  -sENVIRONMENT=web,node -sALLOW_MEMORY_GROWTH=1 -sFILESYSTEM=0 \
  -sEXPORTED_FUNCTIONS="$EXPORTS" -sEXPORTED_RUNTIME_METHODS='["HEAPU8"]' \
  --pre-js "$ROOT/frontend/check-wasm.js" \
  -o "$DIST/fceumm_core.mjs"
cp "$C/fceumm/Copying" "$DIST/LICENSE.fceumm"
git -C "$C/fceumm" archive --format=tar.gz --prefix="fceumm-${FCEUMM_COMMIT:0:7}/" \
  -o "$DIST/fceumm-src.tar.gz" "$FCEUMM_COMMIT"
"$ROOT/frontend/finish-dist.sh" "$DIST" fceumm
