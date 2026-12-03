// Browser test of a built core's loader: node test/browser.mjs dist/<core>
// (dist/snes9x or dist/fceumm), in Chromium, with Playwright
// (install its browser once with `npx playwright install chromium`;
// or set CHROMIUM to the path of a Chromium to use).
//
// Serves the core in the layout Pages uses (<tag>/<core>/ and <tag>/libretro-core.js),
// with pages that pin the .mjs and the wrapper with an import map's integrity hashes,
// as a caller would, and checks that:
// - a secure page loads the core,
// - a .wasm with one bit changed is refused by the loader
//   (which logs why, and never finishes loading),
// - an .mjs with one byte added is refused by the browser,
// - and a page that isn't a secure context (so has no crypto.subtle) refuses to load the core.
// The smoke test (test/smoke.mjs) covers the rest, in Node.
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";

const dist = process.argv[2] || "dist/snes9x";
const coreFile = fs.readdirSync(dist).find((f) => f.endsWith("_core.mjs"));
if (!coreFile) throw new Error(`no core in ${dist}`);
const core = coreFile.slice(0, -"_core.mjs".length);
const wasmFile = `${core}_core.wasm`;

const check = (ok, what) => {
  if (!ok) {
    console.error(`FAIL: ${what}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${what}`);
  }
};
const sha = (algorithm, b) => createHash(algorithm).update(b).digest();

// One release directory per case, each with its own page.
const site = fs.mkdtempSync(path.join(os.tmpdir(), "libretro-wasm-browser-"));
const mjs = fs.readFileSync(path.join(dist, coreFile));
const wasm = fs.readFileSync(path.join(dist, wasmFile));
const wrapper = fs.readFileSync(path.join(dist, "libretro-core.js"));
const changedWasm = Uint8Array.from(wasm);
changedWasm[changedWasm.length >> 1] ^= 1;
const cases = {
  good: { mjs, wasm },
  "changed-wasm": { mjs, wasm: changedWasm },
  "changed-mjs": { mjs: Buffer.concat([mjs, Buffer.from("\n")]), wasm },
};
const integrity = (b) => `sha384-${sha("sha384", b).toString("base64")}`;
for (const [name, files] of Object.entries(cases)) {
  fs.mkdirSync(path.join(site, name, core), { recursive: true });
  fs.writeFileSync(path.join(site, name, core, coreFile), files.mjs);
  fs.writeFileSync(path.join(site, name, core, wasmFile), files.wasm);
  fs.writeFileSync(path.join(site, name, "libretro-core.js"), wrapper);
  // Pins the unchanged .mjs and wrapper, and nothing else.
  const importMap = {
    imports: { core: `./${core}/${coreFile}`, wrapper: "./libretro-core.js" },
    integrity: {
      [`./${core}/${coreFile}`]: integrity(mjs),
      "./libretro-core.js": integrity(wrapper),
    },
  };
  fs.writeFileSync(
    path.join(site, name, "index.html"),
    `<!doctype html>
<meta charset="utf-8">
<script type="importmap">${JSON.stringify(importMap)}</script>
<script type="module">
  try {
    const { default: createCore } = await import("core");
    const { LibretroCore } = await import("wrapper");
    const core = await LibretroCore.create(createCore);
    window.result = { loaded: true, fps: core.fps };
  } catch (e) {
    window.result = { loaded: false, error: String(e.message) };
  }
</script>
`,
  );
}

const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript" };
const server = http.createServer((req, res) => {
  const file = path.join(site, decodeURIComponent(new URL(req.url, "http://x").pathname));
  if (!file.startsWith(site + path.sep) || !fs.existsSync(file)) {
    res.writeHead(404).end();
    return;
  }
  const target = fs.statSync(file).isDirectory() ? path.join(file, "index.html") : file;
  const type = types[path.extname(target)] ?? "application/wasm";
  res.writeHead(200, { "Content-Type": type }).end(fs.readFileSync(target));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;

// 127.0.0.1 is a secure context even over HTTP; "insecure.test" (mapped to it) isn't.
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM || undefined,
  args: ["--host-resolver-rules=MAP insecure.test 127.0.0.1"],
});
// Returns the page's result, or, when the loader refused the .wasm
// (which leaves the page loading forever), what it logged.
async function visit(url) {
  const page = await browser.newPage();
  const logged = [];
  page.on("console", (m) => logged.push(m.text()));
  try {
    await page.goto(url);
    const deadline = Date.now() + 30000;
    while (!logged.some((m) => m.startsWith("Not loading the core"))) {
      if (await page.evaluate(() => globalThis.result)) break;
      if (Date.now() > deadline) throw new Error(`${url} neither loaded nor logged a refusal`);
      await page.waitForTimeout(50);
    }
    // Long enough for a loader that logged and then loaded anyway to say so.
    await page.waitForTimeout(200);
    return {
      secure: await page.evaluate(() => globalThis.isSecureContext),
      ...((await page.evaluate(() => globalThis.result)) ?? { loaded: false, stillLoading: true }),
      logged: logged.join("\n"),
    };
  } finally {
    await page.close();
  }
}
const refused = (r, message) => r.stillLoading && r.logged.includes(message);

try {
  console.log(`Chromium ${browser.version()}, ${core}`);
  let r = await visit(`http://127.0.0.1:${port}/good/`);
  check(r.secure && r.loaded && r.fps > 0, `a secure page loads the core (${JSON.stringify(r)})`);

  r = await visit(`http://127.0.0.1:${port}/changed-wasm/`);
  const built = sha("sha256", wasm).toString("hex");
  check(
    refused(r, `but this loader was built for ${built}`),
    `the loader refuses a .wasm with one bit changed (${r.logged || "it loaded"})`,
  );

  r = await visit(`http://127.0.0.1:${port}/changed-mjs/`);
  check(
    !r.loaded && !r.stillLoading && r.error.includes(coreFile),
    `the browser refuses an .mjs that doesn't match its pin (${r.error ?? "it loaded"})`,
  );

  r = await visit(`http://insecure.test:${port}/good/`);
  check(
    !r.secure && refused(r, "crypto.subtle is missing"),
    `a page that isn't a secure context refuses to load the core (${r.logged || "it loaded"})`,
  );
} finally {
  await browser.close();
  server.close();
  fs.rmSync(site, { recursive: true, force: true });
}
