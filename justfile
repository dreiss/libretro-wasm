# Commands for building, testing, formatting, and linting.
# Run `just` to list them.

set shell := ["bash", "-euo", "pipefail", "-c"]

cores := "snes9x fceumm"
c_files := "frontend/frontend.c"
js_files := '"**/*.{js,mjs}"'

# Where build.sh keeps emsdk and the cores' checkouts.
cache := env_var_or_default("LIBRETRO_WASM_CACHE", "build")

# List the recipes.
default:
    @just --list --unsorted

# Build a core (snes9x or fceumm) into dist/<core>/.
build core:
    cores/{{core}}/build.sh

# Run the smoke test on a core built into dist/<core>/.
test core:
    node test/smoke.mjs dist/{{core}}

# Test a core's loader in Chromium (after `just install-js` and `npx playwright install chromium`).
test-browser core:
    node test/browser.mjs dist/{{core}}

# Build and test every core.
build-test-all:
    for core in {{cores}}; do just build "$core" && just test "$core"; done

# Apply the C and JavaScript formatting.
fmt: fmt-c fmt-js

# Check the C and JavaScript formatting, and lint both.
check core="snes9x": (check-c core) check-js

# Apply the C formatting.
fmt-c:
    clang-format -i {{c_files}}

# Check the C formatting, and lint the C against a built core's libretro.h.
check-c core="snes9x":
    clang-format --dry-run --Werror {{c_files}}
    @test -f {{cache}}/emsdk/emsdk_env.sh && test -d {{cache}}/{{core}} \
        || { echo "clang-tidy needs emsdk and {{core}}'s source: run 'just build {{core}}' first" >&2; exit 1; }
    source {{cache}}/emsdk/emsdk_env.sh >/dev/null 2>&1 && \
        clang-tidy --quiet {{c_files}} -- $(emcc --cflags) -O3 -I {{ \
            if core == "fceumm" { cache / "fceumm/src/drivers/libretro/libretro-common/include" } \
            else { cache / core / "libretro" } }}

# Install the pinned JavaScript tools into node_modules/.
install-js:
    npm ci

# Apply the JavaScript formatting (after `just install-js`).
fmt-js:
    node_modules/.bin/prettier --write {{js_files}}

# Check the JavaScript formatting, and lint the JavaScript (after `just install-js`).
check-js:
    node_modules/.bin/prettier --check {{js_files}}
    node_modules/.bin/eslint .
