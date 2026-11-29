// node --test scripts/room-gif/music.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { mix, lowEndEntry, tame } from "./music.mjs";

const SR = 8000;
const tone = (hz, amp, from, to, len) => Float32Array.from({ length: len * SR }, (_, i) => (i >= from * SR && i < to * SR ? amp * Math.sin((2 * Math.PI * hz * i) / SR) : 0));
const level = (x, from, to) => {
  let s = 0;
  for (let i = from * SR; i < to * SR; i++) s += x[i] * x[i];
  return 10 * Math.log10(s / ((to - from) * SR));
};

// he talks over a quiet intro (0–2 s, `quiet` of the song's level) and over the loud song after it; the music alone
// (the mix without his centred voice), his voice, and the song as it is mixed, where he is quiet (5–5.8 s)
const take = ({ quiet = 0.02, hz = 1000, ...opts } = {}) => {
  const song = Float32Array.from({ length: 6 * SR }, (_, i) => (i < 2 * SR ? quiet : 1) * 0.5 * Math.sin((2 * Math.PI * hz * i) / SR));
  const [first, second] = [tone(600, 0.2, 0.5, 1.5, 6), tone(600, 0.2, 3, 4, 6)];
  const words = first.map((x, i) => x + second[i]);
  const [L] = mix({ voice: words, music: [song, song], sr: SR, speech: [[0.5, 1.5], [3, 4]], fadeIn: 0, fadeOut: 0, ...opts });
  const music = L.map((x, i) => x - words[i]);
  return { music, voice: level(words, 3.2, 3.8), free: level(music, 5, 5.8) };
};

test("the music comes down under his words only as far as it must", () => {
  const { music, voice, free } = take();
  // under him in the loud song: 15 dB below his words (the default margin)
  assert.ok(Math.abs(level(music, 3.2, 3.8) - (voice - 15)) < 1.5, `ducked to ${level(music, 3.2, 3.8) - voice} dB`);
  // where he is quiet, the loud song sits 4 dB below him
  assert.ok(Math.abs(free - (voice - 4)) < 1.5, `between his lines at ${free - voice} dB`);
  // the quiet intro is already far enough below him, so it is left as it is: still 34 dB under the song
  assert.ok(Math.abs(level(music, 0.7, 1.3) - free + 34) < 1.5, `intro at ${level(music, 0.7, 1.3) - free} dB`);
});

test("a quiet intro is brought up under his greeting, as far as the song sits under his words and by 12 dB at most", () => {
  // 20 dB under the song, so 24 dB under him: up 9 dB, to 15 dB under him
  const near = take({ quiet: 0.1, intro: 2 });
  assert.ok(Math.abs(level(near.music, 0.7, 1.3) - (near.voice - 15)) < 1.5, `intro at ${level(near.music, 0.7, 1.3) - near.voice} dB`);
  // 34 dB under the song: up 12 dB, and no more
  const far = take({ intro: 2 });
  assert.ok(Math.abs(level(far.music, 0.7, 1.3) - far.free + 22) < 1.5, `intro at ${level(far.music, 0.7, 1.3) - far.free} dB`);
  // the song itself, from where its beat comes in, is not lifted
  assert.ok(Math.abs(far.free - (far.voice - 4)) < 1.5);
});

test("bass under his words is not turned down, as it does not cover them", () => {
  const { music, free } = take({ hz: 50 });
  assert.ok(Math.abs(level(music, 3.2, 3.8) - free) < 1, `ducked by ${free - level(music, 3.2, 3.8)} dB`);
});

test("his voice's sharp peaks are held near his level, and the rest of it is left alone", () => {
  // a steady tone, 0.1 at its peak, with three short clicks eight times as loud
  const v = Float32Array.from({ length: 2 * SR }, (_, i) => 0.1 * Math.sin((2 * Math.PI * 200 * i) / SR));
  for (const t of [0.5, 1, 1.5]) for (let i = 0; i < 16; i++) v[Math.round(t * SR) + i] += 0.8 * Math.sin((Math.PI * i) / 16);
  const out = tame(v, SR, 11);
  const peak = out.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
  // the clicks at most 11 dB over his level (the tone's RMS; the clicks raise it by under 1 dB)
  assert.ok(20 * Math.log10(peak / (0.1 / Math.SQRT2)) < 12, `peaks at ${20 * Math.log10(peak / (0.1 / Math.SQRT2))} dB over his level`);
  // away from them (before the first, and once the gain is back after one), the voice as it was
  for (const [a, b] of [[0.2, 0.45], [0.85, 0.95]]) for (let i = a * SR; i < b * SR; i++) assert.ok(Math.abs(out[i] - v[i]) < 1e-3, `changed at ${i / SR} s`);
});

test("a song's low end is found where it comes in", () => {
  const sr = 48000;
  const song = Float32Array.from({ length: 6 * sr }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 1200 * i) / sr) + (i >= 4 * sr ? 0.5 * Math.sin((2 * Math.PI * 55 * i) / sr) : 0));
  assert.ok(Math.abs(lowEndEntry(song, sr) - 4) < 0.02);
});
