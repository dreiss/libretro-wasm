# libretro-wasm

Run a [libretro](https://www.libretro.com/) emulator core in the browser
(or Node) as a standalone WebAssembly module, without RetroArch.

The intended use case is automated playback from a recorded input sequence,
either providing a "live movie" that can be watched in the browser,
or doing browser-side rendering of a real video file.
In both cases, you get more simplicity and determinism than
a full RetroArch-based solution.

## Architecture

A small C frontend (`frontend/frontend.c`) is linked together with the core
by Emscripten. JavaScript drives it directly:

- `run(buttons, buttons2)` runs exactly **one** frame
  with RetroPad button masks held on controllers 1 and 2,
  so input timing is exact (useful for replaying recorded input);
- each frame's picture and audio samples come straight from the core;
- the core's memory (work RAM, save RAM) and save states are available.

Nothing is drawn or played for you:
the caller decides what to do with frames and audio
(show them on a canvas, encode them with WebCodecs, hash them, ...).
Every core option keeps its default:
the frontend reports the default value the core declares for each option.

## Cores

This repository contains scripts to build and test some cores.

| Core | System | Build | Pinned source |
|------|--------|-------|---------------|
| snes9x | SNES | `cores/snes9x/build.sh` | [libretro/snes9x](https://github.com/libretro/snes9x) `5a40cd5` |
| fceumm | NES | `cores/fceumm/build.sh` | [libretro/libretro-fceumm](https://github.com/libretro/libretro-fceumm) `fb919fb` |

Toolchain: Emscripten 6.0.11 (installed by the build scripts via emsdk).

## Building

```
just build snes9x   # writes dist/snes9x/ (likewise fceumm)
just test snes9x    # smoke test
just test-browser snes9x   # the loader's checks, in Chromium
```

These are [just](https://just.systems/) recipes; `just` lists them all.
`test-browser` needs `just install-js` and `npx playwright install chromium` first.

`dist/<core>/` then holds:

| File | |
|------|-|
| `<core>_core.mjs` | ES module; its default export creates a module instance |
| `<core>_core.wasm` | the core and frontend |
| `LICENSE.<core>` | the core's license; it applies to the binaries |
| `fceumm-src.tar.gz` | (fceumm only) FCEUmm's source at the pinned commit |
| `libretro-core.js` | the JavaScript wrapper (a copy of `frontend/libretro-core.js`) |
| `LICENSE` | this repository's license, for the wrapper and the frontend |
| `SHA256SUMS` | of the `.mjs`, `.wasm`, and `libretro-core.js` |

The smoke test assembles a small test program for the core's system
(`test/rom_snes/test.s` or `test/rom_nes/test.s`, no game data)
with `ca65` and `ld65`
from [cc65](https://cc65.github.io/) (`apt install cc65`).
Its memory, picture, and sound react to the joypad
in simple, predictable ways,
so the test checks that input, video, and audio really work,
along with determinism and save states.
Both programs behave alike:
three buttons pick the color of the middle half of the screen
(A, X, and Y on the SNES; A, Select, and Start on the NES),
and B plays a tone of about 2 kHz, or 4 kHz with Up.
They also record controller 2's buttons in memory,
so the test checks that both controllers reach the core.

The build is reproducible:
rebuilding from a clean state, from a checkout at a different path,
or on a different machine gives byte-identical files.
For snes9x,
separate CI runs on different GitHub runners
and a from-scratch build on an unrelated Linux x86-64 machine
all produced the same `SHA256SUMS`.
For fceumm,
from-scratch builds at different paths on one machine have been checked,
but not yet builds on different machines.
Other host platforms (macOS, Windows, ARM) have not been checked.

CI (`.github/workflows/build.yml`) builds and smoke-tests every core, and checks formatting and lint, on every push.
A `v*` tag also publishes every core's files as one GitHub release,
with one `SHA256SUMS` covering all of them.

To put the releases on GitHub Pages,
run the `pages` workflow by hand after a release
(Actions tab > pages > Run workflow).
It publishes every release's files at
`https://dreiss.github.io/libretro-wasm/<tag>/`
(for example `v0.0.2/`):
`libretro-core.js` and `LICENSE` there,
and each core's files in `<core>/` below it,
each directory with its own `SHA256SUMS`.
(v0.0.1, first published at `snes9x/v0.0.1/`, is now at `v0.0.1/snes9x/`.)
Each release keeps its own path, so a published file never changes.
GitHub Pages sends `Access-Control-Allow-Origin: *`,
so the files can be loaded from any origin.

## Formatting and linting

```
just install-js   # once, and again when package-lock.json changes
just fmt          # format the C and JavaScript
just check        # check formatting and lint (clang-tidy needs a core built first)
```

## Using it

```js
// Paths within a release's directory on Pages (https://dreiss.github.io/libretro-wasm/<tag>/).
import createCore from "./snes9x/snes9x_core.mjs";   // or "./fceumm/fceumm_core.mjs"
import { LibretroCore, RetroPad, Memory } from "./libretro-core.js";

const core = await LibretroCore.create(createCore);
core.load(romBytes);                     // Uint8Array
core.run(RetroPad.START);                // one frame
core.run(RetroPad.A, RetroPad.B);        // controller 1 holds A, controller 2 holds B
const { data, width, height } = core.frameRGBA();  // RGBA bytes
const samples = core.audio();            // Int16Array, interleaved stereo at core.sampleRate
const wram = core.memory(Memory.SYSTEM_RAM);
const state = core.serialize();
```

Use the `libretro-core.js` from the same release as the core:
it calls the module's `fe_*` functions,
which can change from one release to the next.

To serve the module from another origin, the host must send CORS headers
(`Access-Control-Allow-Origin`).

The `.mjs` has its `.wasm`'s SHA-256 built in,
and refuses to run any other `.wasm`,
so pinning the `.mjs` (for example, by its hash) pins the `.wasm` too.
When the check fails,
the loader logs why to the console,
and the module never finishes loading.
The check needs `crypto.subtle`,
which browsers only provide to secure contexts (HTTPS or localhost pages),
so elsewhere, the check always fails.
Passing your own `instantiateWasm` option skips the check,
leaving the bytes to you.
Emscripten's loader resolves paths against `import.meta.url`,
so if you import the `.mjs` from a `blob:` URL,
replace `import.meta.url` in its text with its real URL first.

The low-level functions
(`fe_*` in `frontend/frontend.c`, listed in `frontend/exports.txt`)
can also be called directly on the module.

### Notes on the cores

With its default options, fceumm:

- maps the NES's A and B to RetroPad A and B.
  RetroPad X and Y are FCEUmm's turbo buttons,
  which are off by default, so they do nothing;
- crops 8 lines at the top and bottom: frames are 256x224;
- plays 48000 Hz audio, through high-pass filters
  that take about 20 frames to settle when a sound stops;
- has 2 KiB of `Memory.SYSTEM_RAM`,
  and `Memory.SAVE_RAM` only for games with battery-backed RAM.

The frontend gives every game the name `game`,
so fceumm can't use its filename heuristic
(tags like `(E)` or `(Europe)`) for the region of iNES 1.0 files.
A PAL game runs as PAL only with an NES 2.0 header
or an entry in FCEUmm's database; otherwise it runs as NTSC.

## Licenses

This repository's own files are under the MIT license (see `LICENSE`),
which releases include for the wrapper and the frontend.

The cores keep their own licenses.
Because each built `.wasm` contains its core,
the core's terms apply to it
even though the frontend code linked into it is MIT-licensed.

snes9x's license permits non-commercial use and distribution,
in source or binary form,
provided its license and copyright notice accompany every copy;
the build copies it to `LICENSE.snes9x` next to the binaries.

FCEUmm is under the GNU General Public License, version 2,
which the build copies to `LICENSE.fceumm`.
Distributing the fceumm binaries means
making their complete source available along with them:
the build writes FCEUmm's source to `fceumm-src.tar.gz`,
and the rest (the frontend and build script) is this repository
at the commit the binaries were built from.
Releases carry both:
`fceumm-src.tar.gz` as a file, and this repository as the tag's source code.
The MIT license of this repository's files is compatible with the GPL.
