// Smoke test for a built core: node test/smoke.mjs dist/<core>
// (dist/snes9x or dist/fceumm),
// through the copy of the wrapper (libretro-core.js) published with it.
//
// Assembles a small test program for the core's system
// (test/rom_snes/test.s or test/rom_nes/test.s, no game data)
// with ca65 and ld65 (from cc65).
// Its memory, picture, and sound react to the joypad
// in the same simple, predictable ways on every system (see test.s).
// Then checks the API, that the program's memory, video, and audio
// respond to input exactly as expected,
// that two fresh instances agree byte for byte,
// and that a save state restores exactly.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// The core's directory, with its own copy of the wrapper.
const dist = process.argv[2] || "dist/snes9x";
const { LibretroCore, Memory, RetroPad } = await import(
  pathToFileURL(path.resolve(dist, "libretro-core.js")).href
);

const testDir = path.dirname(fileURLToPath(import.meta.url));
const { A, B, X, Y, SELECT, START, UP } = RetroPad;

// Assembles test/<dir>/test.s with test/<dir>/<cfg>.
function assemble(dir, cfg, ext) {
  const src = path.join(testDir, dir);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "libretro-wasm-test-"));
  try {
    execFileSync("ca65", ["-o", path.join(tmp, "test.o"), path.join(src, "test.s")], {
      stdio: "inherit",
    });
    execFileSync(
      "ld65",
      ["-C", path.join(src, cfg), "-o", path.join(tmp, `test.${ext}`), path.join(tmp, "test.o")],
      { stdio: "inherit" },
    );
    return new Uint8Array(fs.readFileSync(path.join(tmp, `test.${ext}`)));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// What differs between the systems' test programs.
// Each stores its joypad bits at $10, a frame counter (word) at $12,
// and a count of B presses (word) at $14.
// `joy` reads the joypad bits, and `joyDigits` is how many hex digits they have;
// `joy2` reads controller 2's, which the program records but doesn't act on.
// `colorButtons` are the three buttons that pick the color.
// `expected(buttons)` is what the program shows for given RetroPad buttons:
// its joypad bits, the color (RGB) of the middle half of each line,
// and the frequency of its tone (0 for none).
const systems = {
  snes: {
    rom() {
      const rom = assemble("rom_snes", "lorom.cfg", "sfc");
      // Header checksum. The assembled header holds $FFFF and $0000,
      // which add up the same as any checksum and its complement.
      const sum = rom.reduce((s, b) => (s + b) & 0xffff, 0);
      rom.set([~sum & 0xff, (~sum >> 8) & 0xff, sum & 0xff, sum >> 8], 0x7fdc);
      return rom;
    },
    romSize: 0x8000,
    ramSize: 0x20000,
    fps: 60.0988, // NTSC
    width: 256,
    height: 224,
    // The first frame is spent starting up, before frame interrupts are on.
    startupFrames: 1,
    joy: (ram) => ram[0x10] | (ram[0x11] << 8),
    joy2: (ram) => ram[0x1c] | (ram[0x1d] << 8),
    joyDigits: 4,
    colorButtons: [A, X, Y],
    expected(buttons) {
      // The joypad word the SNES reads ($4218): B Y Sel Start Up Down Left Right A X L R 0 0 0 0
      const order = [
        "B",
        "Y",
        "SELECT",
        "START",
        "UP",
        "DOWN",
        "LEFT",
        "RIGHT",
        "A",
        "X",
        "L",
        "R",
      ];
      let joy = 0;
      order.forEach((name, i) => {
        if (buttons & RetroPad[name]) joy |= 0x8000 >> i;
      });
      // A adds full red, X full green, and Y full blue.
      const color = [buttons & A ? 255 : 0, buttons & X ? 255 : 0, buttons & Y ? 255 : 0];
      const tone = buttons & B ? (buttons & UP ? 4000 : 2000) : 0;
      return { joy, color, tone };
    },
    minPeak: 4000,
    // The sound stops within the frame after B is released.
    silence: { slew: 0, exactFrom: 2 },
    // How many frames' audio after loading a save state is not compared.
    // snes9x's save states leave out the fraction of a sample
    // carried from frame to frame when it resamples audio to 32040 Hz,
    // so the first frame after loading one can have one sample more or less.
    stateSkipsAudio: 1,
  },
  nes: {
    rom: () => assemble("rom_nes", "nrom.cfg", "nes"),
    romSize: 16 + 0x4000 + 0x2000, // iNES header, PRG ROM, CHR ROM
    ramSize: 0x800,
    fps: 60.0998, // NTSC
    // 240 lines, less the 8 at the top and bottom that FCEUmm crops by default.
    width: 256,
    height: 224,
    // The first four frames are spent starting up
    // (mostly waiting for the PPU to warm up), before frame interrupts are on.
    startupFrames: 4,
    joy: (ram) => ram[0x10],
    joy2: (ram) => ram[0x18],
    joyDigits: 2,
    colorButtons: [A, SELECT, START],
    expected(buttons) {
      // The joypad byte the NES reads ($4016), first bit highest: A B Select Start Up Down Left Right
      const order = ["A", "B", "SELECT", "START", "UP", "DOWN", "LEFT", "RIGHT"];
      let joy = 0;
      order.forEach((name, i) => {
        if (buttons & RetroPad[name]) joy |= 0x80 >> i;
      });
      // Palette entries $0F, $16, $1A, $28, $12, $14, $1C, and $30
      // (black, red, green, yellow, blue, magenta, cyan, white)
      // for A (1), Select (2), and Start (4),
      // in FCEUmm's default palette (src/palettes/palettes.h).
      const colors = [
        [0, 0, 0],
        [219, 40, 0],
        [0, 170, 0],
        [243, 190, 60],
        [32, 56, 239],
        [190, 0, 190],
        [0, 130, 138],
        [255, 255, 255],
      ];
      const color =
        colors[(buttons & A ? 1 : 0) | (buttons & SELECT ? 2 : 0) | (buttons & START ? 4 : 0)];
      // Pulse wave: 16 steps of (period + 1) cycles of the 1.789773 MHz CPU.
      const tone = buttons & B ? 236.25e6 / 11 / 12 / (16 * (buttons & UP ? 28 : 56)) : 0;
      return { joy, color, tone };
    },
    minPeak: 2000,
    // FCEUmm's high-pass filters leave an offset after B is released
    // that dies away over about 20 frames.
    // From the second frame after the release, the output may only drift
    // (by at most `slew` from one sample to the next), with no tone,
    // and from the frame `exactFrom` frames after the release
    // it must be exactly 0.
    silence: { slew: 16, exactFrom: 30 },
    stateSkipsAudio: 0,
  },
};
const coreSystems = { snes9x: "snes", fceumm: "nes" };

const coreFile = fs.readdirSync(dist).find((f) => f.endsWith("_core.mjs"));
const coreName = coreFile && coreFile.slice(0, -"_core.mjs".length);
if (!coreSystems[coreName]) throw new Error(`no core this test knows in ${dist}`);
const sys = systems[coreSystems[coreName]];
const { default: createCore } = await import(pathToFileURL(path.resolve(dist, coreFile)).href);

const sha = (b) => createHash("sha256").update(b).digest("hex");
const check = (ok, what) => {
  if (!ok) {
    console.error(`FAIL: ${what}`);
    process.exit(1);
  }
  console.log(`ok: ${what}`);
};
const kib = (n) => `${n / 1024} KiB`;

const rom = sys.rom();
check(rom.length === sys.romSize, `test ROM assembled (${rom.length} bytes)`);

async function boot() {
  const core = await LibretroCore.create(createCore);
  core.load(rom);
  core.memory(Memory.SYSTEM_RAM).fill(0);
  return core;
}

// Whether every line is black at x < 64 and x > 191 and `color` in between.
function frameIs(f, color) {
  for (let y = 0; y < f.height; y++) {
    for (let x = 0; x < f.width; x++) {
      const c = x >= 64 && x <= 191 ? color : [0, 0, 0];
      const i = (y * f.width + x) * 4;
      if (f.data[i] !== c[0] || f.data[i + 1] !== c[1] || f.data[i + 2] !== c[2]) {
        return `(${f.data.subarray(i, i + 3).join(",")}) at ${x},${y}`;
      }
    }
  }
  return "";
}

// The frequency of a tone, from the first and last rising zero crossings
// of the left channel, whether both channels are identical,
// the peak level, and the slew (the most the left channel changes
// from one sample to the next).
function measure(audio, sampleRate) {
  const rising = [];
  let slew = 0;
  for (let i = 2; i < audio.length; i += 2) {
    if (audio[i - 2] < 0 && audio[i] >= 0) rising.push(i / 2);
    slew = Math.max(slew, Math.abs(audio[i] - audio[i - 2]));
  }
  let same = true;
  for (let i = 0; i < audio.length; i += 2) if (audio[i] !== audio[i + 1]) same = false;
  const hz =
    rising.length > 2 ? ((rising.length - 1) * sampleRate) / (rising.at(-1) - rising[0]) : 0;
  return { hz, same, slew, peak: audio.reduce((m, s) => Math.max(m, Math.abs(s)), 0) };
}

// --- The loader's check of the .wasm ---
// The loader refuses any .wasm but the one it was built with
// (frontend/check-wasm.js).
// It can't reject the module factory's promise:
// it logs an error to the console instead, and the promise never settles.
// So this waits for the promise to settle or an error to be logged,
// then gives the promise a little longer.
async function tryLoad(factory, options = {}) {
  const logged = [];
  const consoleError = console.error;
  console.error = (...args) => logged.push(args.join(" "));
  let outcome = "";
  LibretroCore.create(factory, options).then(
    () => (outcome = "loaded"),
    (e) => (outcome = `rejected: ${e?.message ?? e}`),
  );
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  try {
    for (let i = 0; i < 200 && !outcome && !logged.length; i++) await sleep(50);
    await sleep(200);
  } finally {
    console.error = consoleError;
  }
  return { outcome: outcome || "still loading", logged: logged.join("\n") };
}
const refused = (r, message) => r.outcome === "still loading" && r.logged.includes(message);

const wasmFile = coreFile.replace(/\.mjs$/, ".wasm");
const wasm = fs.readFileSync(path.join(dist, wasmFile));
const changed = Uint8Array.from(wasm);
changed[changed.length >> 1] ^= 1;
const tampered = fs.mkdtempSync(path.join(os.tmpdir(), "libretro-wasm-test-"));
try {
  fs.copyFileSync(path.join(dist, coreFile), path.join(tampered, coreFile));
  fs.writeFileSync(path.join(tampered, wasmFile), changed);
  const { default: createTampered } = await import(
    pathToFileURL(path.join(tampered, coreFile)).href
  );
  let r = await tryLoad(createTampered);
  check(
    refused(r, `has SHA-256 ${sha(changed)}, but this loader was built for ${sha(wasm)}`),
    `the loader refuses a .wasm with one bit changed (${r.outcome}; ${r.logged || "nothing logged"})`,
  );
  // A caller's own instantiateWasm supplies the bytes instead, and checks them itself.
  r = await tryLoad(createTampered, {
    instantiateWasm(imports, receiveInstance) {
      WebAssembly.instantiate(wasm, imports).then((result) => receiveInstance(result.instance));
      return {};
    },
  });
  check(r.outcome === "loaded", `a caller's own instantiateWasm replaces the check (${r.outcome})`);
} finally {
  fs.rmSync(tampered, { recursive: true, force: true });
}
// Without crypto.subtle (as in a browser page that isn't a secure context), it refuses to load.
const cryptoProperty = Object.getOwnPropertyDescriptor(globalThis, "crypto");
Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true });
const noCrypto = await tryLoad(createCore);
Object.defineProperty(globalThis, "crypto", cryptoProperty);
check(
  refused(noCrypto, "crypto.subtle is missing"),
  `the loader refuses to load without crypto.subtle (${noCrypto.outcome})`,
);

// --- The API, with no input ---
const a = await boot();
for (let i = 0; i < 120; i++) a.run(0);
const ram = a.memory(Memory.SYSTEM_RAM);
const word = (addr) => ram[addr] | (ram[addr + 1] << 8);
check(ram && ram.length === sys.ramSize, `work RAM is ${kib(sys.ramSize)} (${ram && ram.length})`);
check(a.framesRun === 120, "120 frames run");
check(Math.abs(a.fps - sys.fps) < 0.01, `NTSC frame rate (${a.fps.toFixed(4)})`);
const f0 = a.frameRGBA();
check(
  f0 && f0.width === sys.width && f0.height === sys.height,
  `frame size ${f0 && f0.width}x${f0 && f0.height}`,
);
check(
  a.audio().length > 0 && a.sampleRate > 0,
  `audio: ${a.audio().length / 2} frames at ${a.sampleRate} Hz`,
);
const counted = 120 - sys.startupFrames;
check(
  word(0x12) === counted,
  `the test program counted ${counted} frames (RAM $12 = ${word(0x12)})`,
);

// --- Input: memory, video, and audio ---
// Each step holds `buttons` for `frames` frames.
// Memory and video follow the input in the same frame.
// The tone starts in the frame B is pressed,
// but is only measured from the second frame (the first is partial),
// and it fades out over the frame after B is released
// (and, on some systems, a while longer: see `silence`).
const [C0, C1, C2] = sys.colorButtons;
const steps = [
  { buttons: 0, frames: 2 },
  { buttons: C0, frames: 2 },
  { buttons: C1, frames: 2 },
  { buttons: C2, frames: 2 },
  { buttons: C0 | C1 | C2, frames: 2 },
  { buttons: B, frames: 3 },
  { buttons: B | UP, frames: 3 },
  { buttons: B | C0, frames: 2 },
  { buttons: 0, frames: 3 },
  { buttons: B, frames: 3 },
  { buttons: UP, frames: 3 },
  { buttons: 0, frames: sys.silence.exactFrom },
];
let frames = word(0x12);
let presses = word(0x14);
let prev = 0;
let sinceRelease = 99;
for (const { buttons, frames: n } of steps) {
  const want = sys.expected(buttons);
  const name = `buttons ${buttons.toString(16).padStart(3, "0")}`;
  const problems = new Set();
  let tones = [];
  for (let i = 0; i < n; i++) {
    a.run(buttons);
    frames++;
    if (buttons & B && !(prev & B)) presses++;
    sinceRelease = buttons & B ? 0 : prev & B ? 1 : sinceRelease + 1;
    prev = buttons;
    if (sys.joy(ram) !== want.joy)
      problems.add(`joypad bits $${sys.joy(ram).toString(16)}, not $${want.joy.toString(16)}`);
    if (word(0x12) !== frames) problems.add(`frame counter ${word(0x12)}, not ${frames}`);
    if (word(0x14) !== presses) problems.add(`B presses ${word(0x14)}, not ${presses}`);
    const bad = frameIs(a.frameRGBA(), want.color);
    if (bad) problems.add(`pixel ${bad}, expected (${want.color.join(",")})`);
    const m = measure(a.audio(), a.sampleRate);
    if (want.tone && i > 0) {
      tones.push(m.hz);
      if (Math.abs(m.hz - want.tone) > want.tone * 0.03)
        problems.add(`tone ${m.hz.toFixed(0)} Hz, not ${want.tone.toFixed(0)}`);
      if (m.peak < sys.minPeak) problems.add(`tone peak ${m.peak}`);
      if (!m.same) problems.add("left and right channels differ");
    } else if (!want.tone && sinceRelease >= sys.silence.exactFrom && m.peak !== 0) {
      problems.add(`sound (peak ${m.peak}) with B up`);
    } else if (!want.tone && sinceRelease >= 2 && m.slew > sys.silence.slew) {
      problems.add(`sound (changing by up to ${m.slew} per sample) with B up`);
    }
  }
  const sound = tones.length
    ? `${(tones.reduce((s, t) => s + t, 0) / tones.length).toFixed(0)} Hz tone`
    : "silent";
  check(
    problems.size === 0,
    `${name}: joypad $${want.joy.toString(16).padStart(sys.joyDigits, "0")}, color (${want.color.join(",")}), ${sound}` +
      (problems.size ? `: ${[...problems].join("; ")}` : ""),
  );
}

// --- Controller 2 ---
// Its buttons reach the core on their own port:
// the program reads them separately,
// and controller 1 alone still decides the picture.
for (const [b1, b2] of [
  [0, C0 | B],
  [C1, C2 | UP],
  [C0 | C2, 0],
  [0, C0 | C1 | C2],
]) {
  const want1 = sys.expected(b1);
  const want2 = sys.expected(b2);
  const problems = new Set();
  for (let i = 0; i < 2; i++) {
    a.run(b1, b2);
    if (sys.joy(ram) !== want1.joy)
      problems.add(
        `controller 1 bits $${sys.joy(ram).toString(16)}, not $${want1.joy.toString(16)}`,
      );
    if (sys.joy2(ram) !== want2.joy)
      problems.add(
        `controller 2 bits $${sys.joy2(ram).toString(16)}, not $${want2.joy.toString(16)}`,
      );
    const bad = frameIs(a.frameRGBA(), want1.color);
    if (bad) problems.add(`pixel ${bad}, expected (${want1.color.join(",")})`);
  }
  const hex = (n) => n.toString(16).padStart(3, "0");
  check(
    problems.size === 0,
    `buttons ${hex(b1)} and ${hex(b2)}: joypads $${want1.joy.toString(16).padStart(sys.joyDigits, "0")} ` +
      `and $${want2.joy.toString(16).padStart(sys.joyDigits, "0")}, color (${want1.color.join(",")})` +
      (problems.size ? `: ${[...problems].join("; ")}` : ""),
  );
}
a.run(0);
check(sys.joy2(ram) === 0, "controller 2 defaults to no buttons (run(buttons) alone)");

// --- Determinism and save states ---
async function scripted() {
  const core = await boot();
  const pad = [0, C0, B, B | UP, C1 | C2, 0, B];
  const h = createHash("sha256");
  for (let i = 0; i < 180; i++) {
    core.run(pad[Math.floor(i / 10) % pad.length]);
    h.update(core.frameRGBA().data).update(new Uint8Array(core.audio().buffer));
  }
  return { core, avHash: h.digest("hex") };
}
const s1 = await scripted();
const s2 = await scripted();
check(
  sha(s1.core.memory(Memory.SYSTEM_RAM)) === sha(s2.core.memory(Memory.SYSTEM_RAM)) &&
    s1.avHash === s2.avHash,
  "two fresh instances agree after 180 frames of input (memory, video, and audio)",
);

// Audio is compared from frame `stateSkipsAudio` on (see `systems`).
function play(core) {
  const h = createHash("sha256");
  for (let i = 0; i < 60; i++) {
    core.run(i % 20 < 10 ? B | C0 : C2);
    h.update(core.frameRGBA().data);
    if (i >= sys.stateSkipsAudio) h.update(new Uint8Array(core.audio().buffer));
  }
  return sha(core.memory(Memory.SYSTEM_RAM)) + h.digest("hex");
}
const state = s1.core.serialize();
const after = play(s1.core);
s1.core.unserialize(state);
check(
  play(s1.core) === after,
  `save state restores exactly (memory, video, and audio${sys.stateSkipsAudio ? " after the first frame" : ""})`,
);
console.log("work RAM SHA-256 after the scripted input:", sha(s2.core.memory(Memory.SYSTEM_RAM)));
