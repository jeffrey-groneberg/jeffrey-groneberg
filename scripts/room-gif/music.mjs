// GRIMBYTE's voice with the music under it, for the videos. The music sits a few dB under his voice where he is quiet,
// and while he talks it is turned down only as far as it must be to stay `margin` dB below his words where they are
// heard (300 Hz–4 kHz: its bass does not cover them): a ducker that knows what is coming, so the music is already down
// when he starts, and that listens only to the music he talks over, so a beat coming in after his last word is not
// held back. A song's quiet intro under his greeting is brought up to sit as far below him as the rest of the song.
// A dip at 2.5 kHz in the music leaves room for his consonants.
const BLOCK = 0.01; // s: the ducker works in blocks of 10 ms
const dB = (p) => 10 * Math.log10(p + 1e-12);

// RBJ biquad, in place
function biquad(x, sr, type, f0, q, gain = 0) {
  const A = 10 ** (gain / 40);
  const w = (2 * Math.PI * f0) / sr;
  const [cw, alpha] = [Math.cos(w), Math.sin(w) / (2 * q)];
  const [b0, b1, b2, a0, a1, a2] = {
    peaking: [1 + alpha * A, -2 * cw, 1 - alpha * A, 1 + alpha / A, -2 * cw, 1 - alpha / A],
    highpass: [(1 + cw) / 2, -(1 + cw), (1 + cw) / 2, 1 + alpha, -2 * cw, 1 - alpha],
    lowpass: [(1 - cw) / 2, 1 - cw, (1 - cw) / 2, 1 + alpha, -2 * cw, 1 - alpha],
  }[type];
  let [x1, x2, y1, y2] = [0, 0, 0, 0];
  for (let i = 0; i < x.length; i++) {
    const y = (b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    [x2, x1, y2, y1] = [x1, x[i], y1, y];
    x[i] = y;
  }
}

// mean power per block of a copy band-limited to 100 Hz–8 kHz, as loud as a voice or a mix is heard
function levels(x, sr) {
  const B = Math.round(sr * BLOCK);
  const out = new Float64Array(Math.ceil(x.length / B));
  const ah = Math.exp((-2 * Math.PI * 100) / sr);
  const al = 1 - Math.exp((-2 * Math.PI * 8000) / sr);
  let hp = 0;
  let last = 0;
  let lp = 0;
  for (let i = 0; i < x.length; i++) {
    hp = ah * (hp + x[i] - last);
    last = x[i];
    lp += al * (hp - lp);
    out[(i / B) | 0] += lp * lp;
  }
  return out.map((p) => p / B);
}

// mean power per block in the band that carries words (300 Hz–4 kHz, 24 dB per octave either side)
function speechLevels(x, sr) {
  const B = Math.round(sr * BLOCK);
  const y = Float32Array.from(x);
  for (let i = 0; i < 2; i++) {
    biquad(y, sr, "highpass", 300, Math.SQRT1_2);
    if (4000 < 0.45 * sr) biquad(y, sr, "lowpass", 4000, Math.SQRT1_2);
  }
  const out = new Float64Array(Math.ceil(x.length / B));
  for (let i = 0; i < y.length; i++) out[(i / B) | 0] += y[i] * y[i];
  return out.map((p) => p / B);
}

// The mix: voice (mono, centred) and music ([L, R]) of the same length at sr, with speech the [from, to] seconds where
// he talks. Returns [L, R]. under: how far the music sits below his voice when he is quiet (its loud parts); margin: how
// far below his words it must be while he talks; intro (s): where the song's quiet intro ends (its beat comes in), to
// be brought up under his words by `lift` dB at most; fadeIn and fadeOut (s): the music's, at the start and the end.
export function mix({ voice, music, sr, speech, under = 4, margin = 15, intro = 0, lift = 12, fadeIn = 0.25, fadeOut = 1.6 }) {
  const [L, R] = music.map((c) => Float32Array.from(c));
  for (const c of [L, R]) biquad(c, sr, "peaking", 2500, 0.9, -3);
  const mono = L.map((x, i) => (x + R[i]) / 2);
  const [v, m] = [levels(voice, sr), levels(mono, sr)];
  const [vs, ms] = [speechLevels(voice, sr), speechLevels(mono, sr)];
  const nb = m.length;
  // where he talks: his sentences, run together across pauses under a second
  const talk = new Uint8Array(nb);
  const runs = [];
  for (const [a, b] of [...speech].sort((x, y) => x[0] - y[0])) {
    if (runs.length && a - runs.at(-1)[1] < 1) runs.at(-1)[1] = Math.max(runs.at(-1)[1], b);
    else runs.push([a, b]);
  }
  for (const [a, b] of runs) for (let k = Math.max(0, Math.floor(a / BLOCK)); k < Math.min(nb, Math.ceil((b + 0.1) / BLOCK)); k++) talk[k] = 1;
  // his level: the mean power of his words (heard, and in the band of words); the music's: over 400 ms around each
  // block, all of it, or only where he talks
  const voiced = Uint8Array.from(v, (p, k) => talk[k] && p > 1e-7);
  const mean = (p, to = nb) => {
    let [s, c] = [0, 0];
    for (let k = 0; k < Math.min(nb, to); k++) if (voiced[k]) [s, c] = [s + p[k], c + 1];
    return c ? dB(s / c) : null;
  };
  const [Lv, Ls] = [mean(v) ?? -40, mean(vs) ?? -40];
  const W = 20;
  const around = (p, only) =>
    Float64Array.from(p, (_, k) => {
      let [s, c] = [0, 0];
      for (let j = Math.max(0, k - W); j <= Math.min(nb - 1, k + W); j++) if (!only || only[j]) [s, c] = [s + p[j], c + 1];
      return c ? dB(s / c) : -120;
    });
  const run = around(m);
  const cover = around(ms, talk);
  // the music's loud parts (its 90th percentile) at `under` dB below him
  const sorted = Float64Array.from(run).sort();
  const base = Lv - under - sorted[Math.floor(0.9 * (nb - 1))];
  // the intro under his words: brought up as a whole (its own swell kept) to `margin` below him, `lift` dB at most
  const quiet = intro > 0 ? mean(ms, Math.floor(intro / BLOCK)) : null;
  const up = quiet == null ? 0 : Math.max(0, Math.min(lift, Ls - margin - (quiet + base)));
  // how far it must come down under him, a little ahead of time (60 ms), quick to duck and slow to come back
  const need = Float64Array.from(cover, (l, k) => (talk[k] ? Math.max(0, l + base + (k * BLOCK < intro ? up : 0) - (Ls - margin)) : 0));
  const ahead = Float64Array.from(need, (_, k) => Math.max(...need.subarray(k, k + 7)));
  const gain = new Float64Array(nb);
  const [att, rel] = [1 - Math.exp(-BLOCK / 0.02), 1 - Math.exp(-BLOCK / 0.25)];
  let s = 0;
  for (let k = 0; k < nb; k++) {
    s += (ahead[k] - s) * (ahead[k] > s ? att : rel);
    gain[k] = 10 ** ((base - s) / 20);
  }
  const total = L.length / sr;
  const out = [new Float32Array(L.length), new Float32Array(L.length)];
  for (let i = 0; i < L.length; i++) {
    const t = i / sr;
    const p = t / BLOCK - 0.5;
    const k = Math.max(0, Math.min(nb - 2, Math.floor(p)));
    const f = Math.max(0, Math.min(1, p - k));
    let g = gain[k] * (1 - f) + gain[k + 1] * f;
    // the intro's lift ends in the 10 ms before the beat, which covers it
    if (t < intro) g *= 10 ** ((up * Math.min(1, (intro - t) / 0.01)) / 20);
    if (t < fadeIn) g *= 0.5 - 0.5 * Math.cos((Math.PI * t) / fadeIn);
    if (t > total - fadeOut) g *= 0.5 + 0.5 * Math.cos((Math.PI * (t - total + fadeOut)) / fadeOut);
    out[0][i] = voice[i] + L[i] * g;
    out[1][i] = voice[i] + R[i] * g;
  }
  return out;
}

// His voice with its peaks held at `crest` dB over his level while he talks (the RMS of its 10 ms blocks within 40 dB of
// the loudest), the rest of it as it is: a look-ahead limiter (2 ms ahead, so a peak is already down when it comes; back
// up in 60 ms). A robot's sharp syllables would otherwise leave the final limiter work to do, and the mix short of its
// loudness.
export function tame(voice, sr, crest = 11) {
  const B = Math.round(sr * BLOCK);
  const p = [];
  for (let i = 0; i + B <= voice.length; i += B) {
    let s = 0;
    for (let j = i; j < i + B; j++) s += voice[j] * voice[j];
    p.push(s / B);
  }
  const top = Math.max(...p, 1e-12);
  const talk = p.filter((x) => x > top * 1e-4);
  const thr = Math.sqrt(talk.reduce((s, x) => s + x, 0) / Math.max(1, talk.length)) * 10 ** (crest / 20);
  const n = voice.length;
  const A = Math.max(1, Math.round(sr * 0.002));
  // the gain each sample needs, its lowest over the next A samples (a deque of rising minima), then averaged over A:
  // every average includes the gain the sample itself needs, so no peak gets through
  const need = Float64Array.from(voice, (x) => Math.min(1, thr / Math.max(Math.abs(x), 1e-12)));
  const low = new Float64Array(n);
  const q = new Int32Array(n);
  let [head, tail] = [0, 0];
  for (let i = n - 1; i >= 0; i--) {
    while (tail > head && need[q[tail - 1]] >= need[i]) tail--;
    q[tail++] = i;
    while (q[head] > i + A - 1) head++;
    low[i] = need[q[head]];
  }
  const out = new Float32Array(n);
  const rel = 1 - Math.exp(-1 / (0.06 * sr));
  // the A values before the start count as 1
  let [sum, g] = [A, 1];
  for (let i = 0; i < n; i++) {
    sum += low[i] - (i >= A ? low[i - A] : 1);
    const want = sum / A;
    g = want < g ? want : g + (want - g) * rel;
    out[i] = voice[i] * g;
  }
  return out;
}

// where the low end of a song comes in: the first 5 ms block at which the music below 100 Hz rises 15 dB above the
// half second before and stays up; to check that a song's beat is where the cut expects it
export function lowEndEntry(x, sr) {
  const B = Math.round(sr * 0.005);
  const a = Math.exp((-2 * Math.PI * 100) / sr);
  const e = new Float64Array(Math.floor(x.length / B));
  let lp1 = 0;
  let lp2 = 0;
  for (let i = 0; i < e.length * B; i++) {
    lp1 = a * lp1 + (1 - a) * x[i];
    lp2 = a * lp2 + (1 - a) * lp1;
    e[(i / B) | 0] += lp2 * lp2;
  }
  const mean = (from, to) => e.subarray(Math.max(0, from), to).reduce((s, p) => s + p, 0) / (to - Math.max(0, from));
  for (let k = 100; k + 200 < e.length; k++) if (dB(e[k]) - dB(mean(k - 100, k)) > 15 && dB(mean(k, k + 200)) - dB(mean(k - 100, k)) > 12) return (k * B) / sr;
  return null;
}
