// Added to each core's loader (<core>_core.mjs) with --pre-js,
// so it runs inside the loader's async module factory.
//
// The loader refuses any .wasm but the one it was built with:
// the build replaces @WASM_SHA256@ below with that .wasm's SHA-256,
// and this replaces Emscripten's instantiateAsync(),
// which fetches (or, in Node, reads) the .wasm and instantiates it,
// with one that checks the bytes first.
// So a pinned .mjs pins its .wasm too.
//
// A caller who passes their own instantiateWasm bypasses instantiateAsync(),
// and so this check; the bytes are then theirs to check.

// Emscripten's, from the code this is added to.
// eslint-disable-next-line no-unused-vars -- assigned here, called by Emscripten
/* global instantiateAsync:writable, readAsync */

const expectedWasmSha256 = "@WASM_SHA256@";

instantiateAsync = async (binary, binaryFile, imports) => {
  const bytes = binary ?? (await readAsync(binaryFile));
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error(
      `can't check ${binaryFile}: crypto.subtle is missing ` +
        "(browsers only provide it to secure contexts, such as HTTPS or localhost pages)",
    );
  }
  const digest = new Uint8Array(await subtle.digest("SHA-256", bytes));
  const sha256 = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
  if (sha256 !== expectedWasmSha256) {
    throw new Error(
      `${binaryFile} has SHA-256 ${sha256}, but this loader was built for ${expectedWasmSha256}`,
    );
  }
  return WebAssembly.instantiate(bytes, imports);
};
