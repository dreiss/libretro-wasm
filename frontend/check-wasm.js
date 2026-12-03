// Added to each core's loader (<core>_core.mjs) with --pre-js.
//
// The loader refuses any .wasm but the one it was built with:
// the build replaces @WASM_SHA256@ below with that .wasm's SHA-256,
// and this sets Emscripten's instantiateWasm hook
// to fetch (or, in Node, read) the .wasm, check its SHA-256,
// and only then instantiate it.
// So a pinned .mjs pins its .wasm too.
//
// The hook has no way to report failure,
// so when the check fails, the error goes to the console,
// and the module factory's promise never settles.
// A caller who passes their own instantiateWasm replaces this hook, and so the check;
// the bytes are then theirs to check.

// Emscripten's, from the code this is added to:
/* global Module, findWasmBinary, readAsync */

const expectedWasmSha256 = "@WASM_SHA256@";

async function checkedWasm() {
  const file = findWasmBinary();
  const bytes = await readAsync(file);
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error(
      `can't check ${file}: crypto.subtle is missing ` +
        "(browsers only provide it to secure contexts, such as HTTPS or localhost pages)",
    );
  }
  const digest = new Uint8Array(await subtle.digest("SHA-256", bytes));
  const sha256 = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
  if (sha256 !== expectedWasmSha256) {
    throw new Error(
      `${file} has SHA-256 ${sha256}, but this loader was built for ${expectedWasmSha256}`,
    );
  }
  return bytes;
}

Module["instantiateWasm"] ??= (imports, receiveInstance) => {
  checkedWasm()
    .then((bytes) => WebAssembly.instantiate(bytes, imports))
    .then((result) => receiveInstance(result.instance))
    .catch((e) => console.error(`Not loading the core: ${e.message}`));
  return {};
};
