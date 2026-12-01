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

- `run(buttons)` runs exactly **one** frame with a RetroPad button mask held,
  so input timing is exact (useful for replaying recorded input);
- each frame's picture and audio samples come straight from the core;
- the core's memory (work RAM, save RAM) and save states are available.

Nothing is drawn or played for you:
the caller decides what to do with frames and audio
(show them on a canvas, encode them with WebCodecs, hash them, ...).
Core options keep the defaults the core declares,
unless you choose other values (see [Core options](#core-options)).

## Cores

This repository contains scripts to build and test some cores.

| Core | System | Build | Pinned source |
|------|--------|-------|---------------|
| snes9x | SNES | `cores/snes9x/build.sh` | [libretro/snes9x](https://github.com/libretro/snes9x) `5a40cd5` |
| fceumm | NES | `cores/fceumm/build.sh` | [libretro/libretro-fceumm](https://github.com/libretro/libretro-fceumm) `fb919fb` |

Toolchain: Emscripten 6.0.11 (installed by the build scripts via emsdk).

## Building

```
cores/snes9x/build.sh            # writes dist/snes9x/
node test/smoke.mjs dist/snes9x  # smoke test
cores/fceumm/build.sh            # writes dist/fceumm/
node test/smoke.mjs dist/fceumm
```

`dist/<core>/` then holds:

| File | |
|------|-|
| `<core>_core.mjs` | ES module; its default export creates a module instance |
| `<core>_core.wasm` | the core and frontend |
| `LICENSE.<core>` | the core's license; it applies to the binaries |
| `fceumm-src.tar.gz` | (fceumm only) FCEUmm's source at the pinned commit |
| `SHA256SUMS` | of the `.mjs` and `.wasm` |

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

CI (`.github/workflows/build.yml`) builds and smoke-tests every core on every push.
A `v*` tag also publishes every core's files as one GitHub release,
with one `SHA256SUMS` covering all of them.

To put the releases on GitHub Pages,
run the `pages` workflow by hand after a release
(Actions tab > pages > Run workflow).
It publishes every release's files at
`https://dreiss.github.io/libretro-wasm/<core>/<tag>/`
(for example `snes9x/v0.0.1/`),
each core's directory with its own `SHA256SUMS`.
Each release keeps its own path, so a published file never changes.
GitHub Pages sends `Access-Control-Allow-Origin: *`,
so the files can be loaded from any origin.

## Using it

```js
import createCore from "./snes9x_core.mjs";   // or "./fceumm_core.mjs"
import { LibretroCore, RetroPad, Memory } from "./frontend/libretro-core.js";

const core = await LibretroCore.create(createCore);
core.load(romBytes);                     // Uint8Array
core.run(RetroPad.START);                // one frame
const { data, width, height } = core.frameRGBA();  // RGBA bytes
const samples = core.audio();            // Int16Array, interleaved stereo at core.sampleRate
const wram = core.memory(Memory.SYSTEM_RAM);
const state = core.serialize();
```

To serve the module from another origin, the host must send CORS headers
(`Access-Control-Allow-Origin`).
To check the files before running them, fetch both, verify their hashes,
and pass the `.wasm` bytes in:
`LibretroCore.create(createCore, { wasmBinary })`.
Emscripten's loader resolves paths against `import.meta.url`,
so if you import the `.mjs` from a `blob:` URL,
replace `import.meta.url` in its text with its real URL first.

The low-level functions
(`fe_*` in `frontend/frontend.c`, listed in `frontend/exports.txt`)
can also be called directly on the module.

### Core options

Each core declares its options, each with a list of allowed values.
`core.options()` lists them:
`{ key: { value, default, values } }`.
Choose values when creating the core, so they apply when the game loads:

```js
const core = await LibretroCore.create(createCore, {
  coreOptions: { fceumm_overscan_v_top: "0", fceumm_overscan_v_bottom: "0" },  // all 240 lines
});
```

or during a game with `core.setOption(key, value)`,
which the core picks up at the start of the next `run()`.
Both throw for an option the core doesn't declare
or a value the option doesn't list.
Some options only take effect when a game loads
(fceumm's `fceumm_ramstate`, for example).
fceumm declares a game's dip switch options only once that game is loaded,
so those can only be set with `setOption()`.

### Notes on the cores

With its default options, fceumm:

- maps the NES's A and B to RetroPad A and B.
  RetroPad X and Y are FCEUmm's turbo buttons,
  which are off by default (`fceumm_turbo_enable`), so they do nothing;
- crops 8 lines at the top and bottom: frames are 256x224
  (`fceumm_overscan_v_top` and `fceumm_overscan_v_bottom` change that);
- plays 48000 Hz audio
  (`fceumm_sndrate_hint` also offers `32KHz`, `44KHz`, and `96KHz`),
  through high-pass filters
  that take about 20 frames to settle when a sound stops;
- has 2 KiB of `Memory.SYSTEM_RAM`,
  and `Memory.SAVE_RAM` only for games with battery-backed RAM.

The frontend gives every game the name `game`,
so fceumm can't use its filename heuristic
(tags like `(E)` or `(Europe)`) for the region of iNES 1.0 files.
A PAL game runs as PAL only with an NES 2.0 header
or an entry in FCEUmm's database; otherwise it runs as NTSC.

## Licenses

This repository's own files are under the MIT license (see `LICENSE`).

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
