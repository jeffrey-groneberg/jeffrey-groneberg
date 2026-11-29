#!/usr/bin/env node
// Films the live room at https://jeffrey-groneberg.de/ and cuts it into the hero at the top of the profile README:
// assets/room.gif, an 840×470 advert that loops, and assets/room-still.jpg, its poster for visitors who prefer reduced
// motion. With --video it makes the LinkedIn video instead: the same room in its own, shorter cut at 1920×1080 and
// 60 fps, where GRIMBYTE, the robot in the PC, greets the viewer and explains the page in his own words and a robot's
// voice, with captions that pop up as he speaks, over a synthwave track in the public domain (MUSIC) whose beat the
// cuts follow.
// It is written to $TMPDIR/room-gif/video/jeffrey-groneberg-room.mp4, with the captions as an .srt beside it, and is
// not part of the repository. --video=vertical makes the same video at 1080×1920 for Reels, Shorts and TikTok
// (…/room-gif/vertical/jeffrey-groneberg-room-vertical.mp4), every shot placed for a portrait screen and its text kept
// clear of those apps' own buttons and captions.
//
// Needs Node 22+, Playwright with its Chromium (npm install -g playwright && npx playwright install chromium; a global
// install is found through `npm root -g`, or set NODE_PATH to the node_modules that has it), and ffmpeg, gifski and
// exiftool on PATH (brew install ffmpeg gifski exiftool). The GRIMBYTE scene runs AGENT.EXE's language model on the
// graphics card (WebGPU), so it needs a computer with a GPU, and it downloads the model (about 1.1 GB) into a fresh
// browser profile on every run. The video's voice is made by voice.py (Kokoro, an open-source speech model, with a
// robot effect), which uv runs with its own Python and packages (brew install uv); it fetches the model once.
//
//   node scripts/room-gif/make.mjs                    film, compose and encode
//   node scripts/room-gif/make.mjs compose encode     again from the last run's frames (kept in $TMPDIR/room-gif)
//   node scripts/room-gif/make.mjs film --only=call   film one scene again: room, call or agent
//   node scripts/room-gif/make.mjs --video            the LinkedIn video (the same steps; its frames in …/room-gif/video)
//   node scripts/room-gif/make.mjs --video=vertical   the 9:16 video (its frames in …/room-gif/vertical)
//   node scripts/room-gif/make.mjs --video sound encode   a video's sound again (voice and music), without new frames
//
// Each scene opens the room in a fresh browser profile, silent: the room starts with both sound switches off under
// automation, and warp.js stubs speech (for the video's call, with a stand-in that times GRIMBYTE's line by his voice
// in the video, which is rendered to a file, never played). The HUD's buttons are hidden; the name block stays.
// warp.js slows the page's clock down while a scene is filmed, so every frame is taken at its exact moment however long
// the machine needs to draw it; a scene struck by lightning is filmed again, and one with a script error or a failed
// file stops the run. Before anything is filmed, every caption, the question and GRIMBYTE's lines are checked against
// the live site's own words, and GRIMBYTE's answer goes on screen only if it restates the résumé's highlights in their
// own words (answer.mjs; node --test scripts/room-gif/answer.test.mjs tests that check). The video's music is fetched
// once into its work folder and mixed under his voice by music.mjs (node --test scripts/room-gif/music.test.mjs tests
// the mix).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { answerProblems } from "./answer.mjs";
import { mix, lowEndEntry, tame } from "./music.mjs";

const argv = process.argv.slice(2);
// --video: the 16:9 video; --video=vertical: the 9:16 one, for Reels, Shorts and TikTok
const VIDEO = argv.some((a) => a === "--video" || a.startsWith("--video="));
const VERTICAL = argv.includes("--video=vertical");
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const SITE = "https://jeffrey-groneberg.de/";
const GIF = path.join(ROOT, "assets/room.gif");
const STILL = path.join(ROOT, "assets/room-still.jpg");
// the stage the cut is drawn on (CSS px) and how much larger it is rendered: the GIF's 840×470; the video's the same
// stage 2.3× as large (1932×1081, cut to 1920×1080); the vertical video's 540×960 at 2× (1080×1920)
const W = VERTICAL ? 540 : 840;
const H = VERTICAL ? 960 : 470;
const S = VERTICAL ? 2 : VIDEO ? 2.3 : 1;
const FPS = VIDEO ? 60 : 20;
const VIEW = { width: 1600, height: 900 };
// a scene keeps the frame nearest to every 25 ms of its own time (40 fps), so it can also be played at twice its speed;
// the videos', every 1/60 s
const GRID = VIDEO ? 1000 / 60 : 25;
const WORK = path.join(process.env.ROOM_GIF_WORK || path.join(os.tmpdir(), "room-gif"), VERTICAL ? "vertical" : VIDEO ? "video" : "");
const MOVIE = path.join(WORK, `jeffrey-groneberg-room${VERTICAL ? "-vertical" : ""}.mp4`);

const named = argv.filter((a) => !a.startsWith("--"));
const STEPS = new Set(named.length ? named : ["film", "compose", "encode"]);
const ONLY = argv.find((a) => a.startsWith("--only="))?.slice(7).split(",");

const die = (msg) => {
  console.error(msg);
  process.exit(1);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

// ------------------------------------------------------------------ the copy
// Every line the GIF shows. `from` names the live file that says it in its own words; check() stops the run when one
// is gone. The hook and the call to action ask and invite; they state no fact.
const COPY = {
  hook: { lines: ["Want to really", "get to know me?"], sub: "Don't just read my résumé. Play it." },
  room: {
    lines: ["I build AI agents and", "multi-agent systems on Azure."],
    from: [
      ["index.html", "I build AI agents and multi-agent systems on Azure"],
      ["facts.html", "I build AI agents and multi-agent systems on Azure"],
    ],
  },
  cart: {
    main: "Pick a cartridge.",
    main2: "Play my career.",
    from: [
      ["index.html", "Pick a cartridge"],
      ["index.html", "play my career"],
    ],
  },
  agent: {
    main: "Ask my AI agent about me.",
    sub: "A small language model, right in your browser.",
    from: [
      ["agent.js", "answers your questions about Jeffrey"],
      ["agent.js", "runs a small language model and two search models in your browser"],
    ],
  },
  end: { kick: "Jeffrey Groneberg", main: "Step into my room", url: "jeffrey-groneberg.de" },
};
// asked on the PC: one of the questions AGENT.EXE itself suggests (its question bank ships only questions that passed
// its evals)
const QUESTION = "What are his highlights?";
// the call GRIMBYTE makes from the room's monitor
const CALL = "know";
// The video's voice-over: GRIMBYTE's own lines from the live site, in his voice, each where its words are (`from`).
// He greets whoever is watching over the hook, explains the page over AGENT.EXE and dares them at the end; in between
// he calls from the room's monitor (CALL_VIDEO), where the room itself makes him say his line and shows it in his
// bubble. `em` marks the words his captions play with (see grimWord()).
const VOICE_OVER = {
  hello: { text: "Hello there?", from: ["pc-calls.js", 'text: "Hello there?"'], em: { there: "wobble" } },
  visitor: { text: "Is that a visitor? A real one?", from: ["pc-calls.js", 'text: "Is that a visitor? A real one?"'], em: { visitor: "big", real: "shake" } },
  web: {
    text: "Now the PC is a web page, and I answer questions about Jeffrey. Fine.",
    from: ["agent-persona.js", "Now the PC is a web page, and I answer questions about Jeffrey. Fine."],
    em: { web: "hot", page: "hot", jeffrey: "big", fine: "thud" },
  },
  dare: { text: "Click the monitor. I dare you.", from: ["pc-calls.js", 'text: "Click the monitor. I dare you."'], em: { monitor: "hot", dare: "shake" } },
};
const CALL_VIDEO = "1994";
// The videos' music: "Internal Panic" by HoliznaCC0 (Waves Of Nostalgia 2), a synthwave track its artist dedicated to
// the public domain (CC0 1.0; check() makes sure its page still says so). It has no voice in it, which its tags alone
// do not promise (a vocal separation, Demucs' vocals stem, stays more than 50 dB under the whole track): nothing sings
// or speaks under GRIMBYTE. Its intro is a synth part without drums, and its beat comes in at 13.395 s at 130 bpm:
// GRIMBYTE greets the viewer over the intro, the beat lands on the cut to the room, and the cuts after it fall on its
// beats. Another track needs the same: no voice, an intro of 3.4 s or more, and its beatIn and bpm measured.
const MUSIC = {
  title: "Internal Panic",
  artist: "HoliznaCC0",
  page: "https://freemusicarchive.org/music/holiznacc0/waves-of-nostalgia-2/internal-panic/",
  file: "https://files.freemusicarchive.org/storage-freemusicarchive-org/tracks/ZTtyXbRz8GUl5tII9VGHbsf0E4YhCl6MHPTeMoqx.mp3",
  beatIn: 13.395,
  bpm: 130,
};

const PAGES = {
  "index.html": SITE,
  "facts.html": `${SITE}facts.html`,
  "agent.js": `${SITE}assets/js/dos/agent.js`,
  "pc-calls.js": `${SITE}assets/js/pc-calls.js`,
  "index.json": `${SITE}assets/agent/index.json`,
  "agent-persona.js": `${SITE}assets/js/dos/agent-persona.js`,
};

async function fetchText(url) {
  const r = await fetch(url, { headers: { "cache-control": "no-cache" } });
  if (!r.ok) die(`${url}: HTTP ${r.status}`);
  return r.text();
}

// the site's own words behind every caption, the question and the call
async function check() {
  const text = {};
  for (const [name, url] of Object.entries(PAGES)) text[name] = await fetchText(url);
  const flat = (s) => s.replace(/&amp;/g, "&").replace(/\s+/g, " ");
  const missing = [];
  for (const [id, c] of Object.entries(COPY)) for (const [file, words] of c.from || []) if (!flat(text[file]).includes(words)) missing.push(`${id}: "${words}" in ${file}`);
  if (!JSON.parse(text["index.json"]).candidates?.some((c) => c.q === QUESTION)) missing.push(`AGENT.EXE's question bank no longer has "${QUESTION}"`);
  for (const id of VIDEO ? [CALL_VIDEO] : [CALL]) if (!new RegExp(`id: "${id}"`).test(text["pc-calls.js"])) missing.push(`GRIMBYTE has no call "${id}" (pc-calls.js)`);
  if (VIDEO) for (const [id, v] of Object.entries(VOICE_OVER)) if (!flat(text[v.from[0]]).includes(v.from[1])) missing.push(`voice-over ${id}: "${v.from[1]}" in ${v.from[0]}`);
  if (VIDEO && !(await fetchText(MUSIC.page)).includes("creativecommons.org/publicdomain/zero/1.0")) missing.push(`the music, "${MUSIC.title}", is no longer CC0 on its page (${MUSIC.page})`);
  if (missing.length) die(`The site no longer says what the ${VIDEO ? "video" : "GIF"} claims:\n  ${missing.join("\n  ")}`);
  log("copy: every caption is on the live site");
  return text;
}

// ------------------------------------------------------------------ tools
function playwright() {
  const req = createRequire(import.meta.url);
  try {
    return req("playwright");
  } catch {
    try {
      const root = execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim();
      return req(path.join(root, "playwright"));
    } catch {
      die("Playwright is missing: npm install -g playwright && npx playwright install chromium (or point NODE_PATH at the node_modules that has it)");
    }
  }
}

function needTools(...tools) {
  for (const t of tools) {
    try {
      execFileSync("sh", ["-c", `command -v ${t}`], { stdio: "ignore" });
    } catch {
      die(`${t} is missing on PATH (brew install ${t})`);
    }
  }
}

// ------------------------------------------------------------------ the camera
const GPU = ["--enable-gpu", "--enable-unsafe-webgpu", "--ignore-gpu-blocklist", ...(process.platform === "darwin" ? ["--use-angle=metal"] : [])];
// the HUD's buttons, its hint line and the secrets' toasts; the name block stays
const HIDE = ".hud .pills, .hud-bottom, .toast, .skip { visibility: hidden !important; } :focus, :focus-visible { outline: none !important; }";

// A region of the room in CSS px ({ x, y, w } and, for a frame taller than W×H, h), filmed at 2× the size it is cut
// down to (1.5× for the video; unless the page already has its own scale, dpr), and cut down to k frame px per CSS px:
// the stage's width (W×S) by default; for the vertical video's portrait windows, 1920 px for the room's full height (896
// CSS px under the time code). The time code sits in the 3 px above it.
const TALL = 1920 / 896;
function framing({ x, y, w, h = (w * H) / W, k = (W * S) / w }, dpr) {
  dpr ??= (VIDEO ? 1.5 : 2) * k;
  const out = { w: Math.round((w * k) / 2) * 2, h: Math.round((h * k) / 2) * 2 };
  return { dpr, out, clip: { x, y: y - 3, width: w, height: h + 3 + 1 / dpr }, top: Math.round(3 * dpr) };
}

async function openRoom(pw, { dpr, hash = "", view = VIEW, take = 1, voice = null }) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "room-gif-profile-"));
  profiles.add(profile);
  const ctx = await pw.chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    args: ["--mute-audio", "--autoplay-policy=user-gesture-required", ...GPU],
    viewport: view,
    deviceScaleFactor: dpr,
    colorScheme: "dark",
    reducedMotion: "no-preference",
  });
  if (!process.listeners("exit").includes(sweep)) process.on("exit", sweep);
  // each take its own seed for Math.random, so a take struck by lightning isn't struck again at the same moment
  const seed = (0x5eed2026 + take * 7919) | 0;
  // the video's call: the PC's sound switched on, so GRIMBYTE speaks, through warp.js's stand-in and his real voice
  let pre = "";
  if (voice) {
    await ctx.exposeBinding("__roomgifSay", (_, u) => voice.say(u));
    pre = `window.__roomgifVoices = ${JSON.stringify(voice.list)};\ntry { localStorage.setItem("jg.sound.pc", "on"); } catch {}\n`;
  }
  await ctx.addInitScript({ content: `${pre}window.__roomgifSeed = ${seed};\n${fs.readFileSync(path.join(HERE, "warp.js"), "utf8")}` });
  const page = ctx.pages()[0] || (await ctx.newPage());
  const problems = [];
  let closing = false;
  page.on("pageerror", (e) => problems.push(`script error: ${e.message}`));
  page.on("response", (r) => r.status() >= 400 && problems.push(`${r.status()} ${r.url()}`));
  // a connection that failed (not one the page cancelled itself)
  page.on("requestfailed", (r) => {
    const why = r.failure()?.errorText || "failed";
    if (!closing && !/ERR_ABORTED/.test(why)) problems.push(`${why} ${r.url()}`);
  });
  await page.goto(SITE + hash, { waitUntil: "load" });
  await page.waitForFunction(() => !document.body.classList.contains("is-loading"), null, { timeout: 120000 });
  await page.addStyleTag({ content: HIDE });
  const broken = await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map((i) => i.decode().catch(() => {})));
    return [...document.images].filter((i) => i.getAttribute("src") && i.complete && !i.naturalWidth).map((i) => i.currentSrc || i.src);
  });
  for (const src of broken) problems.push(`an image did not load: ${src}`);
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Animation.enable");
  const close = async () => {
    closing = true;
    await ctx.close();
    fs.rmSync(profile, { recursive: true, force: true });
    profiles.delete(profile);
  };
  // a scene whose page logged a script error or failed to load a file is thrown away, not kept for the cut; one struck
  // by lightning (a full-room flash that reads as a glitch in a GIF) is filmed again
  const done = async (film, { lightning = true } = {}) => {
    await close();
    if (problems.length) {
      fs.rmSync(film.dir, { recursive: true, force: true });
      die(`${film.name}: the room did not run cleanly, so its frames were thrown away:\n  ${problems.join("\n  ")}`);
    }
    if (lightning && film.flashes) {
      fs.rmSync(film.dir, { recursive: true, force: true });
      throw new Struck(film.name);
    }
    fs.writeFileSync(path.join(film.dir, "take.json"), JSON.stringify({ take, seed }));
  };
  return { ctx, page, cdp, problems, close, done, dpr };
}
class Struck extends Error {}
// a run that stops mid-take (a failed check, a timeout, Ctrl-C) still removes its browser profiles and their model. The
// sweep is added once a browser has started, so it runs after Playwright's own exit handler, which kills the browser.
const profiles = new Set();
const sweep = () => {
  for (const p of profiles) {
    try {
      fs.rmSync(p, { recursive: true, force: true, maxRetries: 5 });
    } catch (e) {
      console.error(`could not remove the browser profile ${p}: ${e.message}`);
    }
  }
};

// ------------------------------------------------------------------ GRIMBYTE's voice (the video)
// voice.py says his lines with Kokoro (hexgrad/Kokoro-82M, an open-source speech model under Apache 2.0, in the voice
// GRIM.voice) and makes him a robot: the WORLD vocoder says them again with a flatter, buzzier pitch, a ring modulator
// hums and a short comb is the PC's metal box. uv runs it with its own Python and packages. Not the voice the site
// gives him on a Mac (Apple's Fred): Apple's licence allows its system voices for personal, non-commercial use only,
// and a video is published. Every rendering is kept in WORK/voice, under its text, the voice and voice.py itself.
const GRIM = { voice: "am_michael", speed: 1 };
let grim = null;
function grimVoice() {
  if (grim) return grim;
  needTools("uv");
  const src = path.join(HERE, "voice.py");
  const dir = path.join(WORK, "voice");
  fs.mkdirSync(dir, { recursive: true });
  const code = createHash("sha1").update(fs.readFileSync(src)).digest("hex");
  const keyOf = (text) => createHash("sha1").update(JSON.stringify([text, GRIM, code])).digest("hex").slice(0, 16);
  const meta = (text) => path.join(dir, `${keyOf(text)}.json`);
  // the lines not said yet, in one run (the model loads once)
  const prepare = (texts) => {
    const todo = [...new Set(texts)].filter((text) => !fs.existsSync(meta(text)));
    if (!todo.length) return;
    log(`voice: ${todo.length} sentence${todo.length > 1 ? "s" : ""} in Kokoro's ${GRIM.voice}, as a robot`);
    const lines = todo.map((text) => ({ text, ...GRIM, out: path.join(dir, `${keyOf(text)}.wav`) }));
    const r = spawnSync("uv", ["run", "--quiet", "--script", src], { input: JSON.stringify(lines), encoding: "utf8", maxBuffer: 1 << 26 });
    if (r.status !== 0) die(`voice: voice.py failed\n${String(r.stderr || r.error?.message || "").trim().split("\n").slice(-12).join("\n")}`);
    const said = JSON.parse(r.stdout);
    lines.forEach((l, i) => fs.writeFileSync(meta(l.text), JSON.stringify({ text: l.text, file: l.out, ...said[i] })));
  };
  const say = ({ text }) => {
    prepare([text]);
    return JSON.parse(fs.readFileSync(meta(text), "utf8"));
  };
  // the one voice the stand-in offers the page (warp.js): whichever the page picks, voice.py says it
  return (grim = { list: [{ name: "GRIMBYTE", lang: "en-US", voiceURI: "grimbyte" }], prepare, say });
}

// The sentences the page says GRIMBYTE's lines in, one after the other (agent-persona.js speakable, speech.js
// splitSpeech), in the live site's code
async function grimPlan(page, lines) {
  return page.evaluate(async (lines) => {
    const sp = await import("/assets/js/dos/speech.js");
    const ag = await import("/assets/js/dos/agent-persona.js");
    return Object.fromEntries(Object.entries(lines).map(([id, t]) => [id, sp.splitSpeech(ag.speakable(t))]));
  }, lines);
}

// the live site in a plain browser, to ask its code
async function withSite(pw, fn) {
  const browser = await pw.chromium.launch({ channel: "chromium", headless: true, args: ["--mute-audio"] });
  try {
    const page = await browser.newPage();
    await page.goto(SITE, { waitUntil: "load" });
    return await fn(page);
  } finally {
    await browser.close();
  }
}

// the sentences of the line GRIMBYTE says on the monitor in the video's call (CALL_VIDEO)
async function callLine(page) {
  const line = await page.evaluate((id) => import("/assets/js/pc-calls.js").then((m) => m.LINES.find((l) => l.id === id)), CALL_VIDEO);
  return (await grimPlan(page, { call: line.say || line.text })).call;
}

// The voice-over, said and timed: per line, its sentences (as the page splits them) rendered in his voice, each with its
// words as the captions show them and the moment each is said (s from the sentence's start)
async function grimLines(pw) {
  const plan = await withSite(pw, (page) => grimPlan(page, Object.fromEntries(Object.entries(VOICE_OVER).map(([id, l]) => [id, l.text]))));
  grimVoice().prepare(Object.values(plan).flat());
  const key = (w) => w.toLowerCase().replace(/[^a-z0-9]/g, "");
  const out = {};
  for (const [id, line] of Object.entries(VOICE_OVER)) {
    const said = plan[id];
    const shown = line.text.match(/[^.!?]+[.!?]+/g).map((s) => s.trim());
    if (said.length !== shown.length) die(`voice: "${line.text}" is said in ${said.length} sentences but shown in ${shown.length}`);
    out[id] = said.map((text, i) => {
      const r = grimVoice().say({ text });
      // each word of the sentence as said, from the voice's own word marks; the captions show the line's own words
      const spans = [...text.matchAll(/\S+/g)].map((m) => [m.index, m.index + m[0].length]);
      const words = shown[i].split(/\s+/);
      if (words.length !== spans.length) die(`voice: "${text}" has ${spans.length} words, its caption "${shown[i]}" ${words.length}`);
      const at = spans.map(([a, b]) => r.words.filter((w) => w.from >= a && w.from < b).reduce((m, w) => Math.min(m, w.t), Infinity));
      for (let j = 0; j < at.length; j++) if (!Number.isFinite(at[j])) at[j] = j ? at[j - 1] + 0.12 : 0;
      return { file: r.file, ms: r.ms, words: words.map((w, j) => ({ text: w, t: at[j], em: line.em?.[key(w)] || null })) };
    });
  }
  log(`voice: Kokoro's ${GRIM.voice} as a robot, ${Object.values(out).flat().length} sentences`);
  return out;
}

// the time code warp.js paints: 32 cells of 4 CSS px, white for 1, the virtual time in tenths of a millisecond
function readTimecode(png, dpr) {
  let off = 8;
  let w = 0;
  let type = 0;
  const idat = [];
  let size = 0;
  while (off < png.length && size < 262144) {
    const len = png.readUInt32BE(off);
    const kind = png.toString("latin1", off + 4, off + 8);
    if (kind === "IHDR") {
      w = png.readUInt32BE(off + 8);
      if (png[off + 16] !== 8) return null;
      type = png[off + 17];
    } else if (kind === "IDAT") {
      idat.push(png.subarray(off + 8, off + 8 + len));
      size += len;
    } else if (kind === "IEND") break;
    off += 12 + len;
  }
  const bpp = { 0: 1, 2: 3, 4: 2, 6: 4 }[type];
  if (!w || !bpp) return null;
  const stride = w * bpp;
  const row = Math.floor(dpr);
  let raw;
  try {
    raw = zlib.inflateSync(Buffer.concat(idat), { finishFlush: zlib.constants.Z_SYNC_FLUSH });
  } catch {
    return null;
  }
  if (raw.length < (row + 1) * (stride + 1)) return null;
  let prev = Buffer.alloc(stride);
  let cur = prev;
  for (let r = 0; r <= row; r++) {
    const f = raw[r * (stride + 1)];
    const line = raw.subarray(r * (stride + 1) + 1, (r + 1) * (stride + 1));
    cur = Buffer.alloc(stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let p = 0;
      if (f === 1) p = a;
      else if (f === 2) p = b;
      else if (f === 3) p = (a + b) >> 1;
      else if (f === 4) {
        const q = a + b - c;
        const pa = Math.abs(q - a);
        const pb = Math.abs(q - b);
        const pc = Math.abs(q - c);
        p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[i] = (line[i] + p) & 255;
    }
    prev = cur;
  }
  let v = 0;
  for (let i = 0; i < 32; i++) {
    const x = Math.floor((i * 4 + 2) * dpr);
    const lum = cur[x * bpp];
    if (lum > 40 && lum < 215) return null;
    v = v * 2 + (lum >= 128 ? 1 : 0);
  }
  return v / 10;
}

// One scene on film: frames go through ffmpeg (crop away the time code, Lanczos down to W wide) into WORK/<name>/, with
// times.json holding each frame's moment in ms of the scene's own (virtual) time.
class Film {
  constructor(room, name, region) {
    Object.assign(this, room);
    this.name = name;
    this.region = region;
    Object.assign(this, framing(region, room.dpr));
    this.dir = path.join(WORK, name);
    fs.rmSync(this.dir, { recursive: true, force: true });
    fs.mkdirSync(this.dir, { recursive: true });
    // what the frames show (the region of the page, in CSS px) and at what size, for the vertical cut's windows
    fs.writeFileSync(path.join(this.dir, "film.json"), JSON.stringify({ region: { h: (region.w * H) / W, ...region }, out: this.out }));
    this.misreads = 0;
    this.shots = 0;
  }
  // the virtual ms since the film started, from this process's clock
  now() {
    return this.anchor.v + (performance.now() - this.anchor.r) / this.anchor.k - this.v0;
  }
  async speed(k) {
    const v = await this.page.evaluate((x) => window.__roomgif.warp(x), k);
    await this.cdp.send("Animation.setPlaybackRate", { playbackRate: 1 / k });
    this.anchor = { r: performance.now(), v, k };
    return v;
  }
  async roll(k) {
    await this.page.evaluate(({ x, y }) => window.__roomgif.timecode(x, y), this.clip);
    await this.page.waitForTimeout(200);
    this.v0 = await this.speed(k);
    this.anchor.v = this.v0;
    this.stopping = false;
    this.done = this.capture();
  }
  // wait until the film's own time reaches t ms
  async at(t) {
    const ms = (t - this.now()) * this.anchor.k;
    if (ms > 0) await sleep(ms);
  }
  async cut() {
    this.stopping = true;
    await this.done;
    await this.speed(1);
    this.flashes = await this.page.evaluate(() => window.__roomgif.flashes());
    log(`${this.name}: ${this.times.length} frames over ${(this.times.at(-1) / 1000).toFixed(2)} s (${this.shots} shots, ${this.misreads} without a readable time code${this.flashes ? `, ${this.flashes} lightning` : ""})`);
  }
  async capture() {
    const ff = spawn("ffmpeg", ["-loglevel", "error", "-f", "image2pipe", "-c:v", "png", "-i", "-", "-vf", `crop=iw:ih-${this.top}:0:${this.top},scale=${this.out.w}:${this.out.h}:flags=lanczos`, "-start_number", "0", path.join(this.dir, "%05d.png")], { stdio: ["pipe", "inherit", "inherit"] });
    const times = [];
    let pending = null;
    let last = -Infinity;
    const keep = async (f) => {
      times.push(Math.round(f.t * 10) / 10);
      if (!ff.stdin.write(f.png)) await once(ff.stdin, "drain");
    };
    while (!this.stopping) {
      if (this.every) await sleep(Math.max(0, this.every - (performance.now() - (this.shotAt || 0))));
      this.shotAt = performance.now();
      const { data } = await this.cdp.send("Page.captureScreenshot", { format: "png", clip: { ...this.clip, scale: this.dpr }, optimizeForSpeed: true });
      this.shots++;
      const png = Buffer.from(data, "base64");
      const est = this.now();
      let t = readTimecode(png, this.dpr);
      if (t == null || Math.abs(t - this.v0 - est) > 1000) {
        this.misreads++;
        t = est;
      } else t -= this.v0;
      if (t <= last) continue;
      last = t;
      const slot = Math.round(t / GRID);
      if (pending && slot === pending.slot) {
        if (Math.abs(t - slot * GRID) < Math.abs(pending.t - slot * GRID)) pending = { slot, t, png };
        continue;
      }
      if (pending) await keep(pending);
      pending = { slot, t, png };
    }
    if (pending) await keep(pending);
    ff.stdin.end();
    const [code] = await once(ff, "close");
    if (code !== 0) die(`ffmpeg failed on ${this.name}`);
    this.times = times;
    fs.writeFileSync(path.join(this.dir, "times.json"), JSON.stringify(times));
  }
}

// where the mouse rests between clicks: over the HUD's name, which has no tooltip
const AWAY = [2, 2];

// a real click at the middle of an element (or at a point inside it), as the visitor's mouse would
async function clickOn(page, selector, { fx = 0.5, fy = 0.5 } = {}) {
  const b = await page.locator(selector).first().boundingBox();
  if (!b) die(`nothing to click: ${selector}`);
  await page.mouse.click(b.x + b.width * fx, b.y + b.height * fy);
}
async function cartridge(page, title) {
  return page.evaluate((t) => {
    const b = [...document.querySelectorAll(".crate button")].find((x) => (x.getAttribute("aria-label") || "").includes(t));
    const r = b.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, title);
}

// ------------------------------------------------------------------ the scenes
// the room scene's moments (ms of its own time): the lantern and the PC switched on, the hand over the cartridge, the
// click; the camera's move into the TV is measured while it is filmed (marks.json). The videos' come a little sooner;
// the vertical one's hand waits for the camera's pan from the lantern and the PC to the cartridges.
const ROOM = VERTICAL
  ? { lantern: 250, pc: 700, hover: 2000, click: 2500, end: 10000 }
  : VIDEO
    ? { lantern: 250, pc: 700, hover: 1700, click: 2200, end: 9700 }
    : { lantern: 400, pc: 1100, hover: 2500, click: 3200, end: 10700 };

const SCENES = {
  // The room as a visitor finds it, but with the lantern and the PC switched off for the opening; they come on, and the
  // Career quest cartridge goes into the console. (The ceiling light's cord is left alone: its flicker on reads as a
  // glitch in a GIF, and every flicker is a whole new frame.)
  async room(pw, { take }) {
    // the vertical video's room is filmed whole at the size of its portrait windows (1920 px tall), which pan across it
    const region = VERTICAL ? { x: 0, y: 3, w: 1600, h: 896, k: TALL } : { x: 0, y: 3, w: 1600 };
    const room = await openRoom(pw, { dpr: VERTICAL ? 2.4 : framing(region).dpr, take });
    const { page } = room;
    await page.waitForTimeout(1200);
    await clickOn(page, ".hot-lantern");
    await page.mouse.move(...AWAY);
    await clickOn(page, ".pc-power");
    await page.mouse.move(...AWAY);
    await page.waitForTimeout(1800);
    const film = new Film(room, "room", region);
    await film.roll(VERTICAL ? 24 : VIDEO ? 16 : 12);
    // each switch is clicked and the hand leaves at once, so no tooltip stays in the picture
    await film.at(ROOM.lantern);
    await clickOn(page, ".hot-lantern");
    await page.mouse.move(...AWAY);
    await film.at(ROOM.pc);
    await clickOn(page, ".pc-power");
    await page.mouse.move(...AWAY);
    const c = await cartridge(page, "Career quest");
    await film.at(ROOM.hover);
    await page.mouse.move(c.x, c.y);
    await film.at(ROOM.click);
    // the camera's move into the TV: when the world's transform starts and ends moving, and the jolt as the cartridge
    // clicks in, on the page's clock
    await page.evaluate(() => {
      const world = document.getElementById("world");
      const marks = (window.__marks = {});
      world.addEventListener("transitionrun", (e) => e.target === world && e.propertyName === "transform" && (marks.dolly ??= performance.now()));
      world.addEventListener("transitionend", (e) => e.target === world && e.propertyName === "transform" && (marks.tv ??= performance.now()));
      const look = () => {
        if (world.getAnimations().some((a) => a.constructor === Animation)) marks.seated ??= performance.now();
        if (!marks.seated) requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    await page.mouse.click(c.x, c.y);
    await page.mouse.move(...AWAY);
    await film.at(ROOM.end);
    await film.cut();
    const marks = await page.evaluate(() => window.__marks);
    if (!marks.dolly || !marks.tv || !marks.seated) die(`room: the cartridge's way into the TV was not seen whole (${JSON.stringify(marks)})`);
    fs.writeFileSync(path.join(film.dir, "marks.json"), JSON.stringify({ ...ROOM, seated: Math.round(marks.seated - film.v0), dolly: Math.round(marks.dolly - film.v0), tv: Math.round(marks.tv - film.v0) }, null, 1));
    await room.done(film);
  },

  // GRIMBYTE calls from the room's monitor while the room is idle (the call is started at once, under automation).
  // Before it, the room as a first-time visitor sees it is kept at 2× for the still (poster.png). For the video he
  // says his line (CALL_VIDEO) as he does with the PC's sound on: a key is pressed first (the visitor's first gesture,
  // which lets a page speak), and warp.js's stand-in times the line by his real voice; when he said it is kept
  // (said.json) for the voice-over.
  async call(pw, { take }) {
    // the vertical video's call: the room's right side at its full height (the lantern, his bubble, the monitor)
    const region = VERTICAL ? { x: 1000, y: 3, w: 600, h: 896, k: TALL } : { x: 800, y: 300, w: 800 };
    const voice = VIDEO ? grimVoice() : null;
    // his line rendered before the room opens (the first rendering takes a while), so the voice is there the moment the
    // page asks for it
    if (VIDEO) voice.prepare(await withSite(pw, callLine));
    const room = await openRoom(pw, { dpr: VERTICAL ? 2.4 : framing(region).dpr, take, voice });
    const { page } = room;
    await page.mouse.move(...AWAY);
    await page.waitForFunction(() => globalThis.__pcCalls?.why?.idle, null, { timeout: 30000, polling: 200 });
    await page.waitForTimeout(1500);
    if (VIDEO) {
      await page.keyboard.press("Shift");
      voice.prepare(await callLine(page));
    } else {
      const shot = await page.screenshot({ type: "png" });
      const top = Math.round(3 * room.dpr);
      const fullW = VIEW.width * room.dpr;
      execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "image2pipe", "-c:v", "png", "-i", "-", "-vf", `crop=${fullW}:${Math.round((fullW * H) / W)}:0:${top},scale=${2 * W}:${2 * H}:flags=lanczos`, path.join(WORK, "poster.png")], { input: shot });
    }
    const film = new Film(room, "call", region);
    await film.roll(VERTICAL ? 16 : VIDEO ? 12 : 8);
    await film.at(300);
    await page.evaluate((id) => globalThis.__pcCalls.play(id), VIDEO ? CALL_VIDEO : CALL);
    await film.at(VIDEO ? 7500 : 5800);
    await film.cut();
    if (VIDEO) {
      const v = (ms) => (ms == null ? null : Math.round(ms - film.v0));
      const said = (await page.evaluate(() => window.__roomgifSpeech || [])).map((s) => ({ text: s.text, file: s.file, ms: s.ms, t: v(s.t), end: v(s.end) }));
      if (!said.length) die("call: GRIMBYTE never said his line (the PC's sound, the gesture or the voice failed)");
      log(`call: GRIMBYTE said ${said.map((s) => `"${s.text}" at ${s.t} ms`).join(", ")}`);
      fs.writeFileSync(path.join(film.dir, "said.json"), JSON.stringify(said, null, 1));
    }
    await room.done(film);
  },

  // AGENT.EXE on the PC: the visitor types one of its suggested questions and GRIMBYTE answers it with the language
  // model on the graphics card. Typing is filmed slowed down; the answer in real time (its timings are on screen).
  // The PC is used in a smaller window than the room is filmed in: its terminal keeps a 16 px font and wraps at fewer
  // columns there, so the close-up of the glass shows larger text (the site still counts the window as a computer's,
  // and AGENT.EXE runs). The whole glass is filmed; the cut frames each part of the run in it (marks.json).
  async agent(pw, { take, text }) {
    const view = { width: 1100, height: 619 };
    const room = await openRoom(pw, { dpr: VIDEO ? 6 : 4.5, hash: "#/pc/agent", view, take });
    const { page } = room;
    const prompt = (re, timeout = 120000) =>
      page.waitForFunction(
        (src) => {
          const f = document.querySelector(".dos-cmd");
          return f && !f.hidden && !f.classList.contains("is-idle") && new RegExp(src).test(document.querySelector(".dos-ps")?.textContent || "");
        },
        re.source,
        { timeout, polling: 250 },
      );
    const enter = async (t) => {
      await page.evaluate(() => document.querySelector(".dos-in").focus());
      if (t) await page.keyboard.type(t);
      await page.keyboard.press("Enter");
    };
    await prompt(/\(Y\/N\)/);
    await enter("y");
    log("agent: downloading and starting the model (about 1.1 GB, once per run)");
    // no name: after three empty answers GRIMBYTE calls the visitor PLAYER 1
    for (let i = 0; i < 6; i++) {
      await prompt(/HIGH-SCORE|NAME\?|GRIMBYTE>/, 30 * 60 * 1000);
      if (/GRIMBYTE>/.test(await page.locator(".dos-ps").textContent())) break;
      await enter("");
      await page.waitForTimeout(600);
    }
    await prompt(/GRIMBYTE>/, 30 * 60 * 1000);
    await enter("CLS");
    await prompt(/GRIMBYTE>/);
    await page.waitForTimeout(1500);
    const g = await page.locator(".focus.is-open .dos-glass").boundingBox();
    if (!g || g.width < 260) die(`agent: the PC's glass is not where it should be (${JSON.stringify(g)})`);
    const region = { x: Math.round(g.x - 12), y: Math.round(g.y - 10), w: Math.round(g.width + 24), h: Math.round(g.height + 20) };
    const cols = await page.evaluate(() => +getComputedStyle(document.querySelector("[style*='--cols']")).getPropertyValue("--cols"));
    const before = await page.evaluate(() => (globalThis.__agent?.log || []).filter((e) => e.type === "answer").length);
    // the moments the trace and the answer are painted, and where the answer stands on the glass, on the page's own
    // clock (the time code's): while the model runs, the graphics card paints late, so the page's clock, not this
    // process's, says when they are seen
    await page.evaluate((top) => {
      const log = document.querySelector(".focus.is-open .dos-log");
      const marks = (window.__marks = { at: [] });
      const look = () => {
        const s = log.innerText;
        const now = performance.now();
        if (/· picking a tool/.test(s)) marks.asked ??= now;
        if (/· tool: /.test(s)) marks.traced ??= now;
        const done = [...log.children].find((l) => /^· answered in /.test(l.textContent));
        if (done) marks.answered ??= now;
        const answer = done?.nextElementSibling;
        if (answer) {
          const a = done.getBoundingClientRect();
          const b = answer.getBoundingClientRect();
          marks.at.push([now, a.top - top, b.bottom - top]);
        }
      };
      new MutationObserver(() => requestAnimationFrame(look)).observe(log, { childList: true, subtree: true, characterData: true });
    }, region.y);
    const film = new Film(room, "agent", region);
    await film.roll(VIDEO ? 8 : 5);
    let t = 700;
    await page.evaluate(() => document.querySelector(".dos-in").focus());
    for (const ch of QUESTION) {
      await film.at(t);
      await page.keyboard.type(ch);
      t += ch === " " ? 95 : 60;
    }
    await film.at(t + 500);
    await page.keyboard.press("Enter");
    await film.speed(1);
    // while the model runs on the graphics card, a shot every 300 ms, so the camera doesn't slow the answer down
    film.every = 300;
    await page.waitForFunction((n) => (globalThis.__agent?.log || []).filter((e) => e.type === "answer").length > n, before, { timeout: 300000, polling: 100 });
    await prompt(/GRIMBYTE>/);
    await sleep(900);
    // what follows the answer (its sources, a quip, a suggestion) pushes its first lines off the glass: scrolled back
    // to its "answered in" line, as a visitor rereading it would
    await page.evaluate((top) => {
      const scroll = document.querySelector(".focus.is-open .dos-scroll");
      const done = [...document.querySelectorAll(".focus.is-open .dos-log > *")].find((l) => /^· answered in /.test(l.textContent));
      const pad = parseFloat(getComputedStyle(scroll).paddingTop) || 0;
      scroll.scrollBy({ top: done.getBoundingClientRect().top - scroll.getBoundingClientRect().top - pad, behavior: "instant" });
      const now = performance.now();
      window.__marks.scrolled = now;
      window.__marks.at.push([now, done.getBoundingClientRect().top - top, done.nextElementSibling.getBoundingClientRect().bottom - top]);
    }, region.y);
    await sleep(2500);
    await film.cut();
    const marks = await page.evaluate(() => window.__marks);
    if (!marks.asked || !marks.traced || !marks.answered || !marks.scrolled || !marks.at.length) die(`agent: the run was not seen whole (${JSON.stringify(marks)})`);
    const v = (ms) => Math.round(ms - film.v0);
    // where the answer stands, in the frames' pixels: the "answered in" line's top and the answer's bottom
    const px = film.out.w / region.w;
    const at = marks.at.map(([ms, top, bottom]) => [v(ms), Math.round(top * px), Math.round(bottom * px)]);
    const a = await page.evaluate(() => globalThis.__agent.log.filter((e) => e.type === "answer").at(-1));
    fs.writeFileSync(path.join(film.dir, "answer.json"), JSON.stringify({ q: a.q, text: a.text, files: a.files, quip: a.quipText || null, refused: !!a.refused, asked: v(marks.asked), traced: v(marks.traced), answered: v(marks.answered), scrolled: v(marks.scrolled), at, cols, frame: film.out }, null, 1));
    verifyAnswer(a, text);
    await room.done(film, { lightning: false });
  },
};

// GRIMBYTE's answer goes on screen only if each clause restates one of the résumé's highlights (see answer.mjs).
// Written for QUESTION; another question needs its own check.
function verifyAnswer(a, text) {
  const why = answerProblems(a, text["facts.html"], QUESTION);
  if (why.length) die(`GRIMBYTE's answer can't go on screen: ${why.join("; ")}\n  ${a.text}`);
  log(`agent: "${a.text}" (every clause restates one of the résumé's highlights)`);
}

// ------------------------------------------------------------------ the cut
// The advert in output seconds. A shot is a layer of a scene's frames played through `pieces` ([from ms, to ms,
// speed], back to back, the last frame held to `to`), with its fades and its look. Text is set in the site's own
// fonts over them: the hook, three captions and the call to action.

// the site's easings (site.css --ease-out and --ease-cam), as cubic Béziers
function bezier(x1, y1, x2, y2) {
  const f = (t, a, b) => 3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3;
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (f(mid, x1, x2) < x) lo = mid;
      else hi = mid;
    }
    return f((lo + hi) / 2, y1, y2);
  };
}
const EASE = {
  out: bezier(0.16, 1, 0.3, 1),
  cam: bezier(0.65, 0.02, 0.25, 1),
  in: bezier(0.55, 0, 1, 0.45),
  // overshoots and settles, for GRIMBYTE's words
  back: (x) => (x <= 0 ? 0 : x >= 1 ? 1 : 1 + 2.70158 * (x - 1) ** 3 + 1.70158 * (x - 1) ** 2),
};
const span = (T, a, b) => Math.max(0, Math.min(1, (T - a) / (b - a)));

function shot(scene, at, pieces, more = {}) {
  let T = at;
  const map = [];
  for (const [a, b, speed = 1] of pieces) {
    const d = (b - a) / 1000 / speed;
    map.push({ T0: T, T1: T + d, a, b });
    T += d;
  }
  return { scene, from: at, to: more.to ?? T, map, ...more };
}
// the moment of the scene a shot shows at T, and which of its pieces that is
function sceneAt(s, T) {
  for (const [i, p] of s.map.entries()) if (T < p.T1) return { ms: p.a + ((Math.max(T, p.T0) - p.T0) / (p.T1 - p.T0)) * (p.b - p.a), piece: i };
  return { ms: s.map.at(-1).b, piece: s.map.length - 1 };
}
// a shot played on until T: its last piece runs on at its own speed (past the end of its film, the last frame holds)
function until(s, T) {
  const p = s.map.at(-1);
  if (T > p.T1 && p.T1 > p.T0) p.b += ((T - p.T1) * (p.b - p.a)) / (p.T1 - p.T0);
  p.T1 = Math.max(p.T1, T);
  s.to = Math.max(s.to, T);
  return s;
}

function edit(agent, marks) {
  // the agent's run: the question typed, the trace, the answer (their moments come from its film)
  const A = { asked: agent.asked, traced: agent.traced, scrolled: agent.scrolled };
  const t = {};
  const shots = [];
  // The cards (the hook and the call to action) stand on the dark room out of focus, a little larger so the blur
  // never pulls the night in at the edges. Both use the same picture, so the loop from one to the other only changes
  // the words. Between the scenes are hard cuts, and text comes and goes in a few frames: a GIF stores what changes,
  // and a slow fade is a long run of small changes, which costs size and leaves traces in the encoder's output.
  const soft = { blur: 14, bright: 0.45, sat: 0.9, scale: 1.08 };
  // the TV's boot screens (from the end of the camera's move into it) at twice the speed
  const boot = marks.tv;
  // 1 · the hook
  t.room = 2.4;
  shots.push(shot("room", 0, [[0, 0]], { to: t.room, look: () => soft }));
  // 2 · cut to the dark room: the lantern and the PC come on, and the Career quest cartridge goes into the console. A
  // cut on the click-in to the TV booting it, without the camera's move (every frame of it is a whole new picture);
  // the boot screens at twice the speed
  const room = shot("room", t.room, [
    [0, marks.seated - 25],
    [boot - 150, boot + 2100, 2],
    [boot + 2100, boot + 4100],
  ]);
  shots.push(room);
  // 3 · cut to the PC: GRIMBYTE calls, "I know things about Jeffrey…"
  t.call = room.to;
  const call = shot("call", t.call, [[1400, 4300]]);
  shots.push(call);
  // 4 · cut into the PC's glass (agentShotOf), the answer held to be read
  t.agent = call.to;
  const hold = A.scrolled + 450;
  const agentShot = agentShotOf(agent, t.agent, [
    [250, A.asked + 600],
    [A.traced - 120, A.traced + 650],
    [A.scrolled + 50, hold],
  ]);
  agentShot.to += 4.1;
  shots.push(agentShot);
  // 5 · cut to the call to action; then the words change back to the hook
  t.end = agentShot.to;
  const endShot = shot("room", t.end, [[0, 0]], { to: t.end + 3.8, look: () => soft });
  shots.push(endShot);
  t.loop = endShot.to - 0.45;
  const total = endShot.to;

  // text: [id, in, out], with in = null for text already there at the start (the hook, for the loop); text that
  // leaves with its scene goes at the cut. While the cartridge flies to the console, no caption covers it.
  const R = t.room;
  const C = room.map[1].T0; // the cut to the TV, in output time
  const typed = t.agent + (A.asked - 250) / 1000; // the question sent
  const hover = R + ROOM.hover / 1000;
  const text = [
    ["hook", null, R],
    ["hook", t.loop, null],
    ["scrim", R + 0.3, C],
    ["cap-room", R + 0.35, hover - 0.25],
    ["cap-cart1", hover, C],
    ["scrim", C + 0.3, t.call],
    ["cap-cart2", C + 0.35, t.call],
    ["scrim", t.agent + 0.2, typed + 0.75],
    ["cap-agent", t.agent + 0.25, typed + 0.75],
    ["cap-agent-sub", t.agent + 0.45, typed + 0.75],
    ["end-kick", t.end + 0.2, t.loop - 0.2],
    ["end-main", t.end + 0.3, t.loop - 0.2],
    ["end-pill", t.end + 0.5, t.loop - 0.2],
    ["chip", R + 0.35, t.agent],
  ];
  // the cuts: between the shots, and inside the room's (the click-in to the TV)
  const cuts = [...shots.map((x) => x.to), C];
  return { shots, text, total, t, cuts };
}

// The PC's glass in three pieces (the question typed, the trace, the answer), with a short dissolve over each jump in
// the agent's time (over text on a still glass, so it stays cheap). The glass is filmed whole, taller than the stage:
// the question and the trace are framed from its top, the answer (with its "answered in" line) where it stands once
// the glass is scrolled back to it, in the stage's px (its frames are W×S wide).
function agentShotOf(agent, at, pieces) {
  const s = shot("agent", at, pieces);
  s.look = () => ({ glass: 1 });
  s.dissolves = s.map.slice(1).map((p) => p.T0);
  const f = W / (agent.frame?.w ?? W);
  const frameH = (agent.frame?.h ?? H) * f;
  const block = (agent.at || []).filter(([ms]) => ms <= pieces.at(-1)[1]).at(-1);
  // the answer's view starts just above its "answered in" line, so no part of the line before it shows
  const answerY = block ? Math.round(Math.max(0, Math.min(frameH - H, block[1] * f - 6))) : 0;
  s.views = [0, 0, answerY];
  return s;
}

// The video's cut (about 24 s, short enough to be watched to the end in a feed): the same scenes, timed to GRIMBYTE's
// voice-over (vo, from grimLines()) and to the line the room makes him say on the monitor (said, from the call's
// said.json). Jeffrey's own words stay where he says something about himself (the hook, the room, the career, the call
// to action); where GRIMBYTE talks off screen, his captions; on the monitor, his own bubble. No loop: it ends on the
// call to action.
function editVideo(agent, marks, said, vo) {
  const A = { asked: agent.asked, traced: agent.traced, scrolled: agent.scrolled };
  const t = {};
  const shots = [];
  const voice = []; // what is heard: { file, at, len } in s
  const grim = []; // his captions, one per sentence
  const subs = []; // the lines, for the .srt
  const soft = { blur: 14, bright: 0.45, sat: 0.9, scale: 1.08 };
  const boot = marks.tv;
  // a line of the voice-over from `at`: its sentences one after the other, as the page speaks them; returns its end
  const say = (id, at) => {
    const parts = vo[id];
    const from = at;
    parts.forEach((p, i) => {
      const len = p.ms / 1000;
      voice.push({ file: p.file, at, len });
      grim.push({ at, end: at + len, first: i === 0, last: i === parts.length - 1, words: p.words.map((w) => ({ ...w, t: at + w.t })) });
      at += len + (i < parts.length - 1 ? 0.25 : 0);
    });
    subs.push({ at: from, end: at, text: VOICE_OVER[id].text });
    return at;
  };
  // 1 · the hook, while GRIMBYTE greets whoever is watching, over the music's intro
  let at = say("hello", 0.25);
  at = say("visitor", at + 0.2);
  t.room = at + 0.1;
  // the music's beat comes in on the cut to the room (soundTrack()); a later cut waits for the next beat
  const beat = 60 / MUSIC.bpm;
  const onBeat = (T) => t.room + Math.ceil((T - t.room) / beat - 1e-6) * beat;
  shots.push(shot("room", 0, [[0, 0]], { to: t.room, look: () => soft }));
  // 2 · the room comes alive, the cartridge goes in, the TV boots (at twice the speed) into the career map. The
  // cartridge clicks in on a beat: the room's first moments are trimmed for it (up to 0.2 s), or else played a little
  // faster or slower, to the nearest beat; the map stays until the next beat.
  const seat = (marks.seated - 25) / 1000;
  const over = seat % beat;
  const [trim, pace] = over < 0.2 ? [over, 1] : [0, seat / (Math.round(seat / beat) * beat)];
  const room = shot("room", t.room, [
    [trim * 1000, marks.seated - 25, pace],
    [boot - 150, boot + 2100, 2],
    [boot + 2100, boot + 3000],
  ]);
  until(room, onBeat(room.to));
  shots.push(room);
  // 3 · GRIMBYTE on the monitor, saying his line where the room makes him say it; his bubble shows it
  t.call = room.to;
  const s0 = said[0].t;
  const s1 = Math.max(...said.map((s) => s.end ?? s.t + s.ms));
  const call = shot("call", t.call, [[s0 - 350, s1 + 250]]);
  until(call, onBeat(call.to));
  shots.push(call);
  for (const s of said) voice.push({ file: s.file, at: t.call + (s.t - (s0 - 350)) / 1000, len: ((s.end ?? s.t + s.ms) - s.t) / 1000 });
  subs.push({ at: t.call + 0.35, end: t.call + (s1 - s0 + 350) / 1000, text: said.map((s) => s.text).join(" ") });
  // 4 · into the PC's glass: the question typed, the trace, the answer, while he explains what the page is; the answer
  // then stands on its own for a moment
  t.agent = call.to;
  at = say("web", t.agent + 0.15);
  const agentShot = agentShotOf(agent, t.agent, [
    [800, A.asked + 450],
    [A.traced - 120, A.traced + 650],
    [A.scrolled + 50, A.scrolled + 450],
  ]);
  agentShot.to = onBeat(Math.max(agentShot.to + 0.8, at + 0.7));
  shots.push(agentShot);
  // 5 · the call to action, and his dare; the music fades out under the last beats
  t.end = agentShot.to;
  at = say("dare", t.end + 0.45);
  const endShot = shot("room", t.end, [[0, 0]], { to: onBeat(at + 1.3), look: () => soft });
  shots.push(endShot);
  const total = endShot.to;

  const R = t.room;
  const C = room.map[1].T0; // the cut to the TV
  const text = [
    ["hook", null, R],
    ["scrim", R + 0.3, C],
    ["cap-room", R + 0.35, C],
    ["scrim", C + 0.3, t.call],
    ["cap-cart2", C + 0.35, t.call],
    ["end-kick", t.end + 0.2, null],
    ["end-main", t.end + 0.3, null],
    ["end-pill", t.end + 0.5, null],
    ["chip", R + 0.35, t.agent],
  ];
  const cuts = [...shots.map((x) => x.to), C];
  return { shots, text, total, t, cuts, voice, grim, subs };
}

// The vertical video (540×960, 1080×1920): the same cut with every shot placed for a portrait screen (films: each
// scene's film.json, what its frames show). The room is a full-height window that pans from the lantern and the PC to
// the cartridges, as the hand reaches for them; the TV and the PC's glass are cards over a blurred copy of themselves;
// the call is the room's right side, with the lantern, his bubble and the monitor; the hook and the call to action
// stand on the room out of focus.
function verticalize(E, films) {
  // a window of a film's frames (page px) placed on the stage (dest); or the whole frame, covering the stage
  const win = (f, w, dest) => {
    const k = f.out.w / f.region.w;
    const s = dest.w / (w.w * k);
    return { dx: dest.x, dy: dest.y, dw: dest.w, dh: dest.h, iw: f.out.w * s, ox: (w.x - f.region.x) * k * s, oy: (w.y - f.region.y) * k * s };
  };
  const cover = (f) => {
    const s = Math.max(W / f.out.w, H / f.out.h);
    return { dx: 0, dy: 0, dw: W, dh: H, iw: f.out.w * s, ox: (f.out.w * s - W) / 2, oy: (f.out.h * s - H) / 2 };
  };
  const full = { x: 0, y: 0, w: W, h: H };
  const tall = (896 * W) / H; // a full-height portrait window of the room, in page px
  const soft = { blur: 14, bright: 0.45, sat: 0.9, scale: 1.08 };
  // the pan (page px, at the room's own time): from the lantern and the PC to the cartridges and the console
  const pan = { from: 1600 - tall, to: 520, start: 1000, end: 1900 };
  // the TV's screen and bezel once the camera is in it
  const TV = { x: 345, y: 75, w: 910, h: 770 };
  const tvCard = { x: 14, y: 220, w: 512, h: (512 * TV.h) / TV.w };
  const shots = [];
  for (const s of E.shots) {
    const f = films[s.scene];
    if (s.look?.(0)?.blur) {
      s.place = () => cover(f);
      shots.push(s);
    } else if (s.scene === "room") {
      const at = (ms) => pan.from + (pan.to - pan.from) * EASE.cam(span(ms, pan.start, pan.end));
      s.place = (T, piece, ms) => (piece === 0 ? win(f, { x: at(ms), y: 3, w: tall, h: 896 }, full) : { ...win(f, TV, tvCard), round: 16 });
      shots.push({ ...s, map: s.map.slice(1), from: s.map[1].T0, look: () => soft, place: () => cover(f) }, s);
    } else if (s.scene === "call") {
      s.place = () => win(f, { x: 1600 - tall, y: 3, w: tall, h: 896 }, full);
      shots.push(s);
    } else {
      // the PC's glass whole, so his caption sits under it rather than over the answer
      const card = { x: 14, y: 124, w: 512, h: (512 * f.out.h) / f.out.w };
      shots.push({ ...s, look: () => soft, place: () => cover(f), dissolves: [] });
      Object.assign(s, { look: () => ({ glass: 0 }), views: null, place: () => ({ ...win(f, f.region, card), round: 16 }) });
      shots.push(s);
    }
  }
  return { ...E, shots };
}

// where every layer and every line of text is at T
function frameAt(E, T) {
  const layers = [];
  for (const s of E.shots) {
    if (T < s.from || T >= s.to) continue;
    const look = { blur: 0, bright: 1, sat: 1, scale: 1, ox: 0.5, oy: 0.5, glass: 0, ...(s.look ? s.look(T) : {}) };
    const { ms, piece } = sceneAt(s, T);
    const view = (i) => s.views?.[i] ?? 0;
    let prev = null;
    for (const d of s.dissolves || []) {
      if (T < d || T >= d + 0.15) continue;
      const p = sceneAt(s, d - 0.001);
      prev = { k: (T - d) / 0.15, ms: p.ms, y: view(p.piece) };
    }
    layers.push({ scene: s.scene, ms, y: view(piece), o: 1, ...look, prev, place: s.place ? s.place(T, piece, ms) : null });
  }
  // text rises in over 0.3 s and goes in 0.15 s; at a cut (out at its shot's end) it goes at once
  const cuts = new Set(E.cuts);
  const els = {};
  for (const [id, tin, tout] of E.text) {
    if (tin != null && T < tin) continue;
    if (tout != null && T >= tout && cuts.has(tout)) continue;
    const k = tin == null ? 1 : EASE.out(span(T, tin, tin + 0.3));
    const away = tout == null ? 0 : span(T, tout, tout + 0.15);
    const st = { o: Math.min(k, 1 - away), y: (1 - k) * 14 };
    if (st.o <= 0) continue;
    if (!els[id] || st.o > els[id].o) els[id] = st;
  }
  // the pill's glow breathes once, the way the room's Share pill nudges
  const pill = E.t.end + 1.35;
  els.glow = { o: Math.sin(Math.PI * span(T, pill, pill + 0.9)) * (els["end-pill"]?.o ?? 0), y: 0 };
  return { layers, els, grim: E.grim ? grimAt(E.grim, T) : null };
}

// GRIMBYTE's caption at T: the sentence he is saying, on a plate like his terminal's glass, from just before he starts
// it until the next sentence of his line (or a little after the line ends). The plate springs up with a line's first
// sentence and glitches away after its last; each word pops up as he says it, and a cursor blinks behind him.
function grimAt(list, T) {
  for (const [i, g] of list.entries()) {
    const next = list[i + 1];
    const from = g.at - 0.08;
    const to = g.last ? Math.min(g.end + 0.55, next ? next.at - 0.1 : Infinity) : next.at - 0.02;
    if (T < from || T >= to) continue;
    const up = g.first ? EASE.back(span(T, from, from + 0.24)) : 1;
    const away = g.last ? span(T, to - 0.16, to) : 0;
    return {
      key: i,
      words: g.words.map((w) => [w.text, w.em]),
      plate: { o: (g.first ? Math.min(1, span(T, from, from + 0.08)) : 1) * (1 - away), s: 0.82 + 0.18 * up, y: (1 - up) * 18, x: away ? Math.sin(T * 211) * 10 * away : 0, skew: away * 8 },
      w: g.words.map((w, j) => grimWord(w, T, i * 31 + j)),
      cursor: Math.floor((T - from) * 3.2) % 2 === 0,
    };
  }
  return null;
}

// One of his words at T: it pops up as he says it, overshooting from a tilt, with a flash of a CRT's colour fringes.
// Words he leans on do more: "big" ones swell, "hot" ones glow neon, "shake" ones tremble, "wobble" ones rock like a
// question, and a "thud" drops in heavy and squashes, the way he says "Fine."
function grimWord(w, T, n) {
  const d = T - w.t;
  if (d < 0) return null;
  const r = Math.abs(Math.sin(n * 12.9898) * 43758.5453) % 1;
  const p = span(d, 0, 0.26);
  const st = { o: Math.min(1, d / 0.05), s: 0.35 + 0.65 * EASE.back(p), sx: 1, sy: 1, r: (1 - EASE.out(p)) * (r - 0.5) * 24, x: 0, y: (1 - EASE.out(p)) * 14, fringe: d < 0.09 };
  const k = Math.min(1, d / 0.2);
  if (w.em === "big") st.s *= 1 + 0.06 * Math.sin(Math.PI * span(d, 0.06, 0.4));
  if (w.em === "shake") {
    st.x = Math.sin(T * 71 + n) * 2.4 * k;
    st.y += Math.cos(T * 53 + n) * 1.8 * k;
    st.r += Math.sin(T * 37 + n) * 3.5 * k;
  }
  if (w.em === "wobble") st.r += Math.sin(d * 15) * 12 * Math.exp(-d * 2.4);
  if (w.em === "thud") {
    const fall = span(d, 0, 0.18);
    const squash = Math.sin(Math.PI * span(d, 0.18, 0.42));
    Object.assign(st, { o: 1, s: 1, r: 0, y: -48 * (1 - EASE.in(fall)), sx: 1 + 0.16 * squash, sy: 1 - 0.24 * squash, fringe: false });
  }
  return st;
}

const FONTS = ["m-plus-rounded-1c-500-latin.woff2", "m-plus-rounded-1c-800-latin.woff2", "dotgothic16-400-latin.woff2"];

const ARROW = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 12h14M13 6.5l5.5 5.5-5.5 5.5"/></svg>`;
// sizes for GitHub's phone layout, which shows the GIF about 325 px wide (0.39×): no line under 34 px (13 px there)
// but the chip, which the end card repeats large
const STAGE_CSS = `
  @font-face { font-family: "M PLUS Rounded 1c"; src: url("/fonts/${FONTS[0]}") format("woff2"); font-weight: 500; }
  @font-face { font-family: "M PLUS Rounded 1c"; src: url("/fonts/${FONTS[1]}") format("woff2"); font-weight: 800; }
  :root { --night: #0b1026; --paper: #fff4e0; --paper-dim: #e9dcc4; --lantern: #ffb45a; --neon: #fc4f6f; --neon-rim: #ff9aab; }
  html, body { margin: 0; background: var(--night); }
  .stage { position: relative; width: ${W}px; height: ${H}px; overflow: hidden; color: var(--paper);
    font-family: "M PLUS Rounded 1c", sans-serif; -webkit-font-smoothing: antialiased; text-rendering: geometricPrecision; }
  .layer { position: absolute; inset: 0; width: ${W}px; height: ${H}px; }
  /* a frame taller than the GIF (the PC's glass) is placed by its view; the stage cuts it off */
  .layer img { position: absolute; left: 0; top: 0; width: ${W}px; height: auto; display: block; }
  /* the PC's glass fades out under a cut-off row: at the bottom, and at the top when the view starts inside the glass */
  .layer .glass { position: absolute; left: 0; right: 0; bottom: 0; height: 44px;
    background: linear-gradient(to bottom, rgb(19 32 42 / 0), rgb(19 32 42 / 0.97) 85%); }
  .layer .glass-top { position: absolute; left: 0; right: 0; top: 0; height: 30px;
    background: linear-gradient(to top, rgb(19 32 42 / 0), rgb(19 32 42 / 0.97) 75%); }
  .t { position: absolute; margin: 0; opacity: 0; will-change: transform, opacity; }
  .shadow { text-shadow: 0 3px 0 rgb(26 14 48 / 0.55), 0 8px 24px rgb(0 0 0 / 0.6); }
  #scrim { left: 0; right: 0; bottom: 0; height: 200px;
    background: linear-gradient(to top, rgb(6 9 26 / 0.88), rgb(6 9 26 / 0.66) 40%, rgb(6 9 26 / 0)); }
  .cap { left: 34px; right: 34px; font-weight: 800; font-size: 44px; line-height: 1.1; letter-spacing: 0.002em; }
  .cap-sub { left: 36px; right: 34px; font-weight: 500; font-size: 34px; line-height: 1.2; color: var(--paper-dim); }
  #cap-room, #cap-cart2, #cap-agent-sub { bottom: 28px; }
  #cap-cart1 { bottom: 80px; }
  #cap-agent { bottom: 76px; }
  #hook { left: 0; right: 0; top: 90px; text-align: center; }
  #hook .big { margin: 0; font-weight: 800; font-size: 72px; line-height: 1.04; letter-spacing: -0.004em; }
  #hook .big em { font-style: normal; color: var(--lantern); }
  #hook .sub { margin: 26px 0 0; font-weight: 500; font-size: 34px; color: var(--paper-dim); }
  #hook .sub b { font-weight: 800; color: var(--paper); }
  #end-kick { left: 0; right: 0; top: 90px; text-align: center; font-weight: 800; font-size: 30px; letter-spacing: 0.16em; text-transform: uppercase; color: var(--paper-dim); }
  #end-main { left: 0; right: 0; top: 136px; text-align: center; font-weight: 800; font-size: 66px; line-height: 1.05; }
  #end-pill { left: 0; right: 0; top: 262px; display: flex; justify-content: center; }
  .pill { position: relative; display: inline-flex; align-items: center; gap: 14px; padding: 15px 30px 17px 34px; border-radius: 999px;
    border: 2px solid var(--neon-rim); background: var(--neon); color: var(--night); font-weight: 800; font-size: 40px; line-height: 1; }
  .pill svg { width: 40px; height: 40px; fill: none; stroke: currentColor; stroke-width: 2.8; stroke-linecap: round; stroke-linejoin: round; }
  #glow { left: 0; right: 0; top: 262px; display: flex; justify-content: center; }
  #glow i { display: block; border-radius: 999px; box-shadow: 0 0 16px 4px rgb(252 79 111 / 0.8), 0 0 44px 14px rgb(252 79 111 / 0.35); }
  #chip { top: 16px; right: 18px; padding: 9px 16px 10px; border-radius: 999px; border: 1.5px solid rgb(255 244 224 / 0.82);
    background: rgb(11 16 38 / 0.5); font-weight: 800; font-size: 20px; letter-spacing: 0.05em; color: var(--paper); }
  /* GRIMBYTE's captions (the video): his terminal's font and colours (site.css --pixel, --dos-*) on a plate like its
     glass, with its prompt; sized to its finished sentence when the sentence starts, so words fill it without moving */
  @font-face { font-family: "DotGothic16"; src: url("/fonts/${FONTS[2]}") format("woff2"); font-weight: 400; }
  #grim { position: absolute; left: 0; right: 0; bottom: 20px; margin: 0 auto; width: fit-content; max-width: 760px; box-sizing: border-box; padding: 10px 22px 14px;
    border-radius: 12px; border: 2px solid rgb(133 172 182 / 0.6); opacity: 0; transform-origin: 50% 100%;
    background: repeating-linear-gradient(to bottom, rgb(255 255 255 / 0.035) 0 1px, transparent 1px 3px), rgb(19 32 42 / 0.97);
    box-shadow: 0 12px 32px rgb(0 0 0 / 0.55), 0 0 28px rgb(255 192 98 / 0.16), inset 0 0 22px rgb(0 0 0 / 0.55);
    font-family: "DotGothic16", monospace; color: #ffc062; text-align: left; -webkit-font-smoothing: antialiased; }
  #grim .who { display: block; margin: 0 0 4px; font-size: 19px; letter-spacing: 0.1em; color: #85acb6; }
  #grim .line { display: block; font-size: 36px; line-height: 1.24; }
  #grim .w { display: inline-block; white-space: pre; transform-origin: 50% 78%; text-shadow: 0 0 12px rgb(255 192 98 / 0.45); }
  #grim .w.big { font-size: 1.2em; color: #ffe2a8; text-shadow: 0 0 16px rgb(255 226 168 / 0.6); }
  #grim .w.hot, #grim .w.shake { color: var(--neon); text-shadow: 0 0 14px rgb(252 79 111 / 0.75); }
  #grim .w.thud { color: #eab06a; }
  #grim .w.fringe { color: var(--paper); text-shadow: -3px 0 rgb(252 79 111 / 0.95), 3px 0 rgb(79 214 252 / 0.95), 0 0 12px rgb(255 192 98 / 0.6); }
  #grim .cur { display: inline-block; width: 0.5em; height: 0.92em; margin-left: 0.12em; vertical-align: -0.1em; background: #ffc062;
    box-shadow: 0 0 10px rgb(255 192 98 / 0.65); }
`;
// The vertical video's text, inside what Reels, Shorts and TikTok leave clear of their own buttons and captions: below
// 115 and above 720 (230 and 1440 px of 1920), and off the right 115
const STAGE_CSS_V = `
  #scrim { top: 0; bottom: auto; height: 330px; background: linear-gradient(to bottom, rgb(6 9 26 / 0.86), rgb(6 9 26 / 0.62) 55%, rgb(6 9 26 / 0)); }
  .cap { left: 26px; right: 112px; font-size: 34px; line-height: 1.12; }
  #cap-room, #cap-cart2 { top: 130px; bottom: auto; }
  #hook { top: 210px; }
  #hook .big { font-size: 52px; }
  #hook .sub { margin-top: 22px; font-size: 24px; }
  #end-kick { top: 230px; font-size: 20px; }
  #end-main { top: 264px; font-size: 46px; }
  #end-pill, #glow { top: 352px; }
  .pill { gap: 10px; padding: 12px 22px 14px 26px; font-size: 27px; }
  .pill svg { width: 28px; height: 28px; }
  #chip { top: auto; bottom: 254px; left: 26px; right: auto; padding: 7px 12px 8px; font-size: 15px; }
  #grim { left: 24px; right: auto; margin: 0; bottom: 250px; max-width: 404px; padding: 8px 16px 11px; transform-origin: 0 100%; }
  #grim .who { font-size: 13px; }
  #grim .line { font-size: 26px; }
`;

function stageHtml() {
  const { hook, cart, room, agent, end } = COPY;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${STAGE_CSS}${VERTICAL ? STAGE_CSS_V : ""}</style></head><body>
<div class="stage" id="stage">
  <div class="layer" id="L0"><img alt=""><img class="prev" alt=""><div class="glass"></div><div class="glass-top"></div></div>
  <div class="layer" id="L1"><img alt=""><img class="prev" alt=""><div class="glass"></div><div class="glass-top"></div></div>
  <div class="layer" id="L2"><img alt=""><img class="prev" alt=""><div class="glass"></div><div class="glass-top"></div></div>
  <div class="t" id="scrim"></div>
  <p class="t cap shadow" id="cap-room">${room.lines.join("<br>")}</p>
  <p class="t cap shadow" id="cap-cart1">${cart.main}</p>
  <p class="t cap shadow" id="cap-cart2">${cart.main2}</p>
  <p class="t cap shadow" id="cap-agent">${agent.main}</p>
  <p class="t cap-sub shadow" id="cap-agent-sub">${agent.sub}</p>
  <div class="t shadow" id="hook"><p class="big">${hook.lines[0]}<br>${hook.lines[1].replace(/me\?$/, "<em>me?</em>")}</p><p class="sub">${hook.sub.replace(/Play it\.$/, "<b>Play it.</b>").replace("'", "’")}</p></div>
  <p class="t shadow" id="end-kick">${end.kick}</p>
  <p class="t shadow" id="end-main">${end.main}</p>
  <div class="t" id="glow"><i></i></div>
  <div class="t" id="end-pill"><span class="pill">${end.url}${ARROW}</span></div>
  <p class="t" id="chip">${end.url}</p>${VIDEO ? `\n  <div id="grim"><span class="who">GRIMBYTE&gt;</span><span class="line"></span></div>` : ""}
</div></body></html>`;
}

// the room's frames, the stage and the fonts, all from one made-up origin; for the video drawn S× as large
async function stagePage(pw, fonts) {
  const browser = await pw.chromium.launch({ channel: "chromium", headless: true, args: GPU });
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: S });
  await page.route("https://stage.invalid/**", (route) => {
    const p = decodeURIComponent(new URL(route.request().url()).pathname);
    if (p === "/") return route.fulfill({ contentType: "text/html; charset=utf-8", body: stageHtml() });
    if (p.startsWith("/fonts/")) return route.fulfill({ contentType: "font/woff2", body: fonts[path.basename(p)] });
    if (p.startsWith("/f/")) return route.fulfill({ contentType: "image/png", body: fs.readFileSync(path.join(WORK, p.slice(3))) });
    return route.fulfill({ status: 404, body: "" });
  });
  await page.goto("https://stage.invalid/");
  await page.evaluate(async () => {
    await document.fonts.load('36px "DotGothic16"');
    await document.fonts.ready;
    // the glow sits exactly under the pill
    const r = document.querySelector("#end-pill .pill").getBoundingClientRect();
    Object.assign(document.querySelector("#glow i").style, { width: `${r.width}px`, height: `${r.height}px` });
  });
  const loaded = await page.evaluate(() => [...document.fonts].filter((f) => f.status === "loaded").length);
  if (loaded < FONTS.length) die("the site's fonts did not load into the stage");
  return { browser, page };
}

async function fetchFonts() {
  const fonts = {};
  for (const f of FONTS) {
    const r = await fetch(`${SITE}assets/fonts/${f}`);
    if (!r.ok) die(`${f}: HTTP ${r.status}`);
    fonts[f] = Buffer.from(await r.arrayBuffer());
  }
  return fonts;
}

function frameIndex(times, ms) {
  let lo = 0;
  let hi = times.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] < ms) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 && Math.abs(times[lo - 1] - ms) <= Math.abs(times[lo] - ms) ? lo - 1 : lo;
}

// The cut, from the films: the GIF's (edit) or a video's (editVideo, for the vertical one placed by verticalize), with
// the frames' moments of each scene
async function cutOf(pw, text) {
  const times = {};
  for (const s of ["room", "call", "agent"]) {
    const f = path.join(WORK, s, "times.json");
    if (!fs.existsSync(f)) die(`no frames of ${s} yet: film first`);
    times[s] = JSON.parse(fs.readFileSync(f, "utf8"));
  }
  const agent = JSON.parse(fs.readFileSync(path.join(WORK, "agent", "answer.json"), "utf8"));
  // the answer on film is checked again against the résumé as it is now
  verifyAnswer(agent, text);
  const marks = JSON.parse(fs.readFileSync(path.join(WORK, "room", "marks.json"), "utf8"));
  let E = VIDEO ? editVideo(agent, marks, JSON.parse(fs.readFileSync(path.join(WORK, "call", "said.json"), "utf8")), await grimLines(pw)) : edit(agent, marks);
  if (VERTICAL) E = verticalize(E, Object.fromEntries(["room", "call", "agent"].map((s) => [s, JSON.parse(fs.readFileSync(path.join(WORK, s, "film.json"), "utf8"))])));
  return { E, times };
}

async function compose(pw, text) {
  const { E, times } = await cutOf(pw, text);
  const fonts = await fetchFonts();
  const { browser, page } = await stagePage(pw, fonts);
  const cdp = await page.context().newCDPSession(page);
  // the GIF's frames go to WORK/out; the video's into a lossless master (FFV1), which encode cuts to 1920×1080
  let ff = null;
  const out = path.join(WORK, "out");
  if (VIDEO) {
    ff = spawn("ffmpeg", ["-loglevel", "error", "-y", "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "png", "-i", "-", "-c:v", "ffv1", "-level", "3", "-g", "1", "-slices", "16", "-pix_fmt", "bgr0", path.join(WORK, "master.mkv")], { stdio: ["pipe", "inherit", "inherit"] });
  } else {
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });
  }
  const n = Math.round(E.total * FPS);
  const src = (scene, ms) => `/f/${scene}/${String(frameIndex(times[scene], ms)).padStart(5, "0")}.png`;
  for (let i = 0; i < n; i++) {
    const T = i / FPS;
    const f = frameAt(E, T);
    const state = {
      layers: f.layers.map((l) => ({ ...l, src: src(l.scene, l.ms), prevSrc: l.prev ? src(l.scene, l.prev.ms) : null, prevY: l.prev?.y ?? 0, prevO: l.prev ? 1 - EASE.cam(l.prev.k) : 0 })),
      els: f.els,
      grim: f.grim,
    };
    await page.evaluate(async ({ layers, els, grim }) => {
      const L = [...document.querySelectorAll(".layer")];
      const waits = [];
      L.forEach((el, i) => {
        const l = layers[i];
        el.style.display = l ? "block" : "none";
        if (!l) return;
        const [img, prev] = el.querySelectorAll("img");
        if (img.getAttribute("src") !== l.src) {
          img.src = l.src;
          waits.push(img.decode());
        }
        img.style.top = `${-l.y}px`;
        prev.style.display = l.prevSrc ? "block" : "none";
        if (l.prevSrc) {
          if (prev.getAttribute("src") !== l.prevSrc) {
            prev.src = l.prevSrc;
            waits.push(prev.decode());
          }
          prev.style.top = `${-l.prevY}px`;
          prev.style.opacity = l.prevO;
        }
        el.querySelector(".glass").style.opacity = l.glass;
        el.querySelector(".glass-top").style.opacity = l.glass && l.y > 0 ? 1 : 0;
        el.style.opacity = l.o;
        el.style.transformOrigin = `${l.ox * 100}% ${l.oy * 100}%`;
        el.style.transform = l.scale !== 1 ? `scale(${l.scale})` : "none";
        el.style.filter = l.blur > 0.01 || l.bright !== 1 || l.sat !== 1 ? `blur(${l.blur}px) brightness(${l.bright}) saturate(${l.sat})` : "none";
        // the vertical video's layers are windows placed on the stage (a card has round corners and a shadow)
        const p = l.place;
        if (p) {
          Object.assign(el.style, { left: `${p.dx}px`, top: `${p.dy}px`, width: `${p.dw}px`, height: `${p.dh}px` });
          Object.assign(el.style, p.round ? { borderRadius: `${p.round}px`, boxShadow: "0 18px 48px rgb(0 0 0 / 0.55), 0 0 0 2px rgb(133 172 182 / 0.4)" } : { borderRadius: "", boxShadow: "" });
          for (const im of [img, prev]) Object.assign(im.style, { width: `${p.iw}px`, left: `${-p.ox}px`, top: `${-p.oy}px` });
        }
      });
      for (const el of document.querySelectorAll(".t")) {
        const s = els[el.id];
        el.style.opacity = s ? s.o : 0;
        el.style.transform = s && s.y ? `translateY(${s.y}px)` : "none";
      }
      // GRIMBYTE's caption: a new sentence is laid out whole first and the plate keeps that size, then each word shows
      // as he says it, with the cursor behind the last
      const g = document.getElementById("grim");
      if (g && !grim) g.style.opacity = 0;
      if (g && grim) {
        const line = g.querySelector(".line");
        if (g.dataset.key !== String(grim.key)) {
          g.dataset.key = grim.key;
          Object.assign(g.style, { width: "", height: "", transform: "none" });
          line.textContent = "";
          grim.words.forEach(([word, em], j) => {
            if (j) line.append(" ");
            const s = document.createElement("span");
            s.className = em ? `w ${em}` : "w";
            s.textContent = word;
            line.append(s);
          });
          const cur = document.createElement("span");
          cur.className = "cur";
          line.append(cur);
          Object.assign(g.style, { width: `${g.offsetWidth + 1}px`, height: `${g.offsetHeight}px` });
        }
        const spans = line.querySelectorAll(".w");
        grim.w.forEach((st, j) => {
          const s = spans[j];
          s.style.display = st ? "" : "none";
          if (!st) return;
          s.style.opacity = st.o;
          s.style.transform = `translate(${st.x}px, ${st.y}px) rotate(${st.r}deg) scale(${st.s * st.sx}, ${st.s * st.sy})`;
          s.classList.toggle("fringe", st.fringe);
        });
        line.querySelector(".cur").style.opacity = grim.cursor ? 1 : 0;
        const p = grim.plate;
        g.style.opacity = p.o;
        g.style.transform = `translate(${p.x}px, ${p.y}px) skewX(${p.skew}deg) scale(${p.s})`;
      }
      await Promise.all(waits);
    }, state);
    // (a DevTools screenshot comes back at CSS px unless its clip's scale is the page's)
    const { data } = await cdp.send("Page.captureScreenshot", { format: "png", ...(VIDEO ? { clip: { x: 0, y: 0, width: W, height: H, scale: S }, optimizeForSpeed: true } : {}) });
    const png = Buffer.from(data, "base64");
    if (ff) {
      if (!ff.stdin.write(png)) await once(ff.stdin, "drain");
    } else fs.writeFileSync(path.join(out, `${String(i).padStart(5, "0")}.png`), png);
  }
  if (ff) {
    ff.stdin.end();
    const [code] = await once(ff, "close");
    if (code !== 0) die("ffmpeg failed on the video's master");
    await soundTrack(E);
  } else await poster(page, cdp);
  await browser.close();
  log(`compose: ${n} frames at ${FPS} fps (${E.total.toFixed(2)} s)`);
}

// the still for visitors who prefer reduced motion: the room as a first-time visitor sees it, with the hook and the
// call to action, at 2×
async function poster(page, cdp) {
  await page.evaluate(() => {
    for (const el of document.querySelectorAll(".layer, .t")) el.style.cssText = "";
    for (const el of document.querySelectorAll(".layer")) el.style.display = "none";
    const L = document.querySelector("#L0");
    L.style.display = "block";
    L.style.opacity = 1;
    L.querySelector("img").src = "/f/poster.png";
    L.querySelector("img").style.top = "0px";
    L.querySelector(".prev").style.display = "none";
    L.querySelector(".glass").style.opacity = 0;
    L.querySelector(".glass-top").style.opacity = 0;
    const show = (id, css = "") => {
      document.getElementById(id).style.cssText = `opacity:1;${css}`;
    };
    show("scrim", "height:230px");
    document.getElementById("cap-room").innerHTML = "Want to really<br>get to know me?";
    show("cap-room", "bottom:92px;font-size:40px");
    show("end-pill", "top:auto;bottom:24px;left:34px;right:auto;justify-content:flex-start;transform:scale(0.72);transform-origin:0 100%");
  });
  await page.evaluate(() => document.querySelector("#L0 img").decode());
  const { data } = await cdp.send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: W, height: H, scale: 2 } });
  fs.writeFileSync(path.join(WORK, "still.png"), Buffer.from(data, "base64"));
}

// ------------------------------------------------------------------ the encode
function encode() {
  const out = path.join(WORK, "out");
  const frames = fs.readdirSync(out).filter((f) => f.endsWith(".png")).sort().map((f) => path.join(out, f));
  if (!frames.length) die("nothing to encode: compose first");
  const raw = path.join(WORK, "room.raw.gif");
  execFileSync("gifski", ["--quiet", "--fps", String(FPS), "--quality", String(QUALITY.q), "--motion-quality", String(QUALITY.motion), "--lossy-quality", String(QUALITY.lossy), "--repeat", "0", "--output", raw, ...frames], { stdio: "inherit" });
  // no gifsicle pass: it re-encodes gifski's lossy compression losslessly and makes the file bigger
  fs.copyFileSync(raw, GIF);
  execFileSync("exiftool", ["-q", "-overwrite_original", "-all=", GIF]);
  // the still: a JPEG without metadata
  execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-i", path.join(WORK, "still.png"), "-q:v", "4", "-map_metadata", "-1", STILL]);
  execFileSync("exiftool", ["-q", "-overwrite_original", "-all=", STILL]);
  const kb = (f) => `${Math.round(fs.statSync(f).size / 1024)} KB`;
  log(`encode: ${path.relative(ROOT, GIF)} ${kb(GIF)} (${frames.length} frames at ${FPS} fps, ${(frames.length / FPS).toFixed(2)} s), ${path.relative(ROOT, STILL)} ${kb(STILL)}`);
}
// gifski: full motion quality, as anything lower keeps stale pixels where the picture changes slowly (a fade leaves
// traces on the dark cards)
const QUALITY = { q: 80, motion: 100, lossy: 60 };

// The video's sound (48 kHz, WORK/mix.wav): GRIMBYTE's voice, every sentence where the cut puts it, with the music
// under it (music.mjs mix()), its beat on the cut to the room; and his lines with their times as captions (.srt beside
// the video)
async function soundTrack(E) {
  const SR = 48000;
  const n = Math.round(E.total * SR);
  const decode = (file, ch, args = []) => {
    const raw = execFileSync("ffmpeg", ["-v", "error", ...args, "-i", file, "-f", "f32le", "-ac", String(ch), "-ar", String(SR), "-"], { maxBuffer: 1 << 30 });
    return new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
  };
  const said = new Float32Array(n);
  for (const v of E.voice) {
    const s = decode(v.file, 1);
    const at = Math.round(v.at * SR);
    const len = Math.min(s.length, Math.round(v.len * SR), n - at);
    // a sentence cut short (the call ended over it) fades out in 15 ms instead of clicking
    const fade = len < s.length ? Math.round(0.015 * SR) : 0;
    for (let i = 0; i < len; i++) said[at + i] += s[i] * Math.min(1, (len - i) / (fade || 1));
  }
  // his sharp syllables held near his level, so the final limiter has little to do
  const voice = tame(said, SR);
  // the song, kept in WORK once fetched; its beat must still come in where the cut expects it
  const song = path.join(WORK, path.basename(new URL(MUSIC.file).pathname));
  if (!fs.existsSync(song)) {
    const r = await fetch(MUSIC.file);
    if (!r.ok) die(`the music (${MUSIC.file}): HTTP ${r.status}`);
    fs.writeFileSync(song, Buffer.from(await r.arrayBuffer()));
  }
  const near = Math.max(0, MUSIC.beatIn - 3);
  const entry = near + (lowEndEntry(decode(song, 1, ["-ss", String(near), "-t", "7"]), SR) ?? NaN);
  if (!(Math.abs(entry - MUSIC.beatIn) <= 0.02)) die(`the music's beat does not come in at ${MUSIC.beatIn} s (${Number.isNaN(entry) ? "not near it at all" : `but at ${entry.toFixed(3)} s`}): has the file changed?`);
  // from where its beat lands on the cut to the room (with silence first, if the hook is longer than its intro)
  const from = MUSIC.beatIn - E.t.room;
  const lr = decode(song, 2, ["-ss", String(Math.max(0, from)), "-t", String(E.total + 1)]);
  const pre = Math.round(Math.max(0, -from) * SR);
  const music = [new Float32Array(n), new Float32Array(n)];
  for (let i = pre; i < n && 2 * (i - pre) + 1 < lr.length; i++) {
    music[0][i] = lr[2 * (i - pre)];
    music[1][i] = lr[2 * (i - pre) + 1];
  }
  // its intro, until the beat, under his greeting
  const [L, R] = mix({ voice, music, sr: SR, speech: E.voice.map((v) => [v.at, v.at + v.len]), intro: E.t.room });
  const inter = new Float32Array(2 * n);
  const under = new Float32Array(2 * n);
  for (let i = 0; i < n; i++) {
    inter[2 * i] = L[i];
    inter[2 * i + 1] = R[i];
    under[2 * i] = L[i] - voice[i];
    under[2 * i + 1] = R[i] - voice[i];
  }
  // the mix, and its two stems (his voice, the music as it sits under it) for checking or mixing anew
  const wav = (name, ch, data) => execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "f32le", "-ar", String(SR), "-ac", String(ch), "-i", "-", "-c:a", "pcm_f32le", path.join(WORK, name)], { input: Buffer.from(data.buffer) });
  wav("mix.wav", 2, inter);
  wav("voice.wav", 1, voice);
  wav("music.wav", 2, under);
  const beat = 60 / MUSIC.bpm;
  const cuts = [...new Set(E.cuts.filter((c) => c < E.total - 1e-6).map((c) => c.toFixed(3)))].map(Number).sort((a, b) => a - b);
  log(`sound: "${MUSIC.title}" by ${MUSIC.artist} (CC0) from ${from.toFixed(2)} s, its beat on the cut to the room at ${E.t.room.toFixed(2)} s; cuts at ${cuts.map((c) => `${c.toFixed(2)} s (beat ${((c - E.t.room) / beat).toFixed(2)})`).join(", ")}`);
  const ts = (s) => {
    const ms = Math.round(s * 1000);
    const p = (v, l = 2) => String(v).padStart(l, "0");
    return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
  };
  fs.writeFileSync(MOVIE.replace(/\.mp4$/, ".srt"), E.subs.map((s, i) => `${i + 1}\n${ts(s.at)} --> ${ts(s.end)}\nGRIMBYTE: ${s.text}\n`).join("\n"));
}

// The video for LinkedIn: the master cut to 1920×1080, H.264 (High, 4:2:0, BT.709) at 60 fps, and the sound in AAC,
// brought to -14 LUFS in one go (measured first). Its few peaks over -1.5 dBTP are held down by a limiter that works at
// four times the sample rate, so between the samples too, and AAC's own overshoot stays under -1 dBTP; no metadata
function encodeVideo() {
  const master = path.join(WORK, "master.mkv");
  const sound = path.join(WORK, "mix.wav");
  if (!fs.existsSync(master) || !fs.existsSync(sound)) die("nothing to encode: compose first");
  const probe = spawnSync("ffmpeg", ["-hide_banner", "-i", sound, "-af", "loudnorm=print_format=json", "-f", "null", "-"], { encoding: "utf8" });
  const at = probe.stderr.lastIndexOf("{");
  const m = JSON.parse(probe.stderr.slice(at, probe.stderr.indexOf("}", at) + 1));
  const norm = `volume=${(-14 - m.input_i).toFixed(2)}dB,aresample=192000,alimiter=limit=${(10 ** (-1.5 / 20)).toFixed(4)}:attack=1:release=60:level=false:latency=true`;
  const fw = Math.round(W * S);
  // the 16:9 master is 1932×1081, cut to 1920×1080; the vertical one is 1080×1920 as it is
  const crop = VERTICAL ? "" : `crop=1920:1080:${(fw - 1920) / 2}:0,`;
  const video = `[0:v]${crop}scale=out_color_matrix=bt709:out_range=tv:flags=lanczos+accurate_rnd+full_chroma_int,format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv[v]`;
  // the limiter leaves its last 2 ms out: silence makes up for them, so the sound ends with the last frame
  const samples = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=duration_ts", "-of", "csv=p=0", sound], { encoding: "utf8" }).trim();
  const audio = `[1:a]${norm},aresample=48000,apad=whole_len=${samples}[a]`;
  execFileSync(
    "ffmpeg",
    [
      ...["-loglevel", "error", "-y", "-i", master, "-i", sound, "-filter_complex", `${video};${audio}`, "-map", "[v]", "-map", "[a]"],
      ...["-c:v", "libx264", "-preset", "slow", "-crf", "16", "-profile:v", "high", "-level:v", "4.2", "-x264-params", "aq-mode=3", "-maxrate", "24M", "-bufsize", "48M", "-g", "120"],
      ...["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"],
      ...["-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart"],
      ...["-map_metadata", "-1", "-map_chapters", "-1", "-fflags", "+bitexact", "-flags:v", "+bitexact", "-flags:a", "+bitexact", MOVIE],
    ],
    { stdio: "inherit" },
  );
  const mb = (fs.statSync(MOVIE).size / 1e6).toFixed(1);
  log(`encode: ${MOVIE} (${mb} MB, sound at ${m.input_i} LUFS brought to -14), captions in ${path.basename(MOVIE, ".mp4")}.srt`);
}

// ------------------------------------------------------------------ main
const pw = STEPS.has("film") || STEPS.has("compose") || STEPS.has("sound") ? playwright() : null;
needTools(...(VIDEO ? ["ffmpeg", "ffprobe"] : ["ffmpeg", "gifski", "exiftool"]));
fs.mkdirSync(WORK, { recursive: true });
const text = await check();
if (STEPS.has("film")) {
  for (const [name, scene] of Object.entries(SCENES)) {
    if (ONLY && !ONLY.includes(name)) continue;
    for (let take = 1; ; take++) {
      log(`filming ${name}${take > 1 ? ` (take ${take})` : ""}…`);
      try {
        await scene(pw, { take, text });
        break;
      } catch (e) {
        if (!(e instanceof Struck) || take >= 4) throw e;
        log(`${name}: lightning struck during the take, filming it again`);
      }
    }
  }
}
if (STEPS.has("compose")) await compose(pw, text);
// the video's sound again, without new frames (compose makes it too)
else if (VIDEO && STEPS.has("sound")) await soundTrack((await cutOf(pw, text)).E);
if (STEPS.has("encode")) (VIDEO ? encodeVideo : encode)();
