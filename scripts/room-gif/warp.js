// Injected into the live room before any of its own scripts (Playwright's addInitScript, see make.mjs). It never
// changes what the room does, only the clock it runs on while a scene is filmed:
//
// - One virtual clock for the page's JavaScript: performance.now(), Date, requestAnimationFrame's timestamp and every
//   setTimeout/setInterval follow it. make.mjs slows it down while it films (window.__roomgif.warp(k)) and slows the
//   CSS and Web Animations by the same factor through DevTools (Animation.setPlaybackRate), so a frame that takes the
//   machine longer to draw is never a dropped frame in the GIF.
// - A fixed seed for Math.random (one per take), so the street, the rain and the room's own choices repeat from run to
//   run.
// - A silent speechSynthesis (the room itself starts with both sound switches off under automation). For the video's
//   call (window.__roomgifVoices, set by make.mjs) a stand-in instead that speaks with GRIMBYTE's real voice: it offers
//   the system's voices, hands each utterance to window.__roomgifSay, which renders it (say.swift) and gives its length,
//   fires the page's start and end events on the virtual clock as a real voice would, and notes when each was said
//   (window.__roomgifSpeech).
// - A time code: a strip of 32 cells, 2 px high, that carries the virtual time of the frame it is painted in. make.mjs
//   reads it back from every screenshot to put the frame at its exact moment, and crops it away.
// - A count of lightning flashes while a scene is filmed, so make.mjs can film a struck scene again.
(() => {
  // mulberry32, seeded per take by make.mjs
  let seed = (window.__roomgifSeed ?? 0x5eed2026) | 0;
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const realNow = performance.now.bind(performance);
  const realRaf = window.requestAnimationFrame.bind(window);
  const realTimeout = window.setTimeout.bind(window);
  const RealDate = Date;
  const start = realNow();
  const dateZero = RealDate.now();
  let k = 1;
  let baseReal = start;
  let baseVirt = start;
  const virt = () => baseVirt + (realNow() - baseReal) / k;

  performance.now = virt;
  const dateNow = () => dateZero + (virt() - start);
  function WarpDate(...args) {
    if (!new.target) return new RealDate(dateNow()).toString();
    return args.length ? new RealDate(...args) : new RealDate(dateNow());
  }
  WarpDate.prototype = RealDate.prototype;
  WarpDate.now = dateNow;
  WarpDate.parse = RealDate.parse;
  WarpDate.UTC = RealDate.UTC;
  window.Date = WarpDate;

  window.requestAnimationFrame = (cb) => realRaf(() => cb(virt()));

  // timers due in virtual time, run in due order by a pump that checks every few real milliseconds
  const timers = new Map();
  let nextId = 1e6;
  const add = (fn, delay, args, repeat) => {
    const d = Math.max(0, Number(delay) || 0);
    const id = nextId++;
    timers.set(id, { fn, d, args, repeat, due: virt() + d, seq: id });
    return id;
  };
  const clear = (id) => void timers.delete(id);
  window.setTimeout = (fn, delay, ...args) => add(fn, delay, args, false);
  window.setInterval = (fn, delay, ...args) => add(fn, delay, args, true);
  window.clearTimeout = clear;
  window.clearInterval = clear;
  const pump = () => {
    for (let guard = 0; guard < 1000; guard++) {
      const now = virt();
      let next = null;
      for (const [id, t] of timers) if (t.due <= now && (!next || t.due < next[1].due || (t.due === next[1].due && t.seq < next[1].seq))) next = [id, t];
      if (!next) break;
      const [id, t] = next;
      if (t.repeat) {
        t.due += Math.max(t.d, 1);
        t.seq = nextId++;
      } else timers.delete(id);
      try {
        if (typeof t.fn === "function") t.fn(...t.args);
      } catch (e) {
        reportError(e);
      }
    }
    realTimeout(pump, 2);
  };
  realTimeout(pump, 2);

  const quiet = {
    speak() {},
    cancel() {},
    pause() {},
    resume() {},
    getVoices: () => [],
    speaking: false,
    pending: false,
    paused: false,
    onvoiceschanged: null,
    addEventListener() {},
    removeEventListener() {},
  };
  const list = window.__roomgifVoices;
  let synth = quiet;
  if (Array.isArray(list)) {
    const voices = list.map((v) => Object.freeze({ name: v.name, lang: v.lang, voiceURI: v.voiceURI, localService: true, default: false }));
    const said = (window.__roomgifSpeech = []);
    const queue = [];
    let cur = null;
    const fire = (u, type, more = {}) => {
      const e = Object.assign(new Event(type), { utterance: u, charIndex: 0, elapsedTime: 0, ...more });
      try {
        u[`on${type}`]?.call(u, e);
      } catch (err) {
        reportError(err);
      }
      u.dispatchEvent(e);
    };
    const next = () => {
      if (cur || !queue.length) return;
      const u = (cur = queue.shift());
      const entry = { text: String(u.text), voice: u.voice?.voiceURI || null, rate: +u.rate, pitch: +u.pitch, volume: +u.volume };
      u.__entry = entry;
      const quietOne = !entry.text.trim() || !(entry.volume > 0);
      Promise.resolve(quietOne ? { ms: 0 } : window.__roomgifSay(entry)).then((r) => {
        if (cur !== u) return;
        entry.t = performance.now();
        if (!quietOne) {
          Object.assign(entry, { file: r.file, ms: r.ms });
          said.push(entry);
        }
        fire(u, "start");
        u.__timer = setTimeout(() => {
          entry.end = performance.now();
          cur = null;
          fire(u, "end", { elapsedTime: r.ms });
          next();
        }, r.ms);
      });
    };
    class Utterance extends EventTarget {
      constructor(text = "") {
        super();
        Object.assign(this, { text, voice: null, lang: "", rate: 1, pitch: 1, volume: 1, onstart: null, onend: null, onerror: null, onboundary: null, onpause: null, onresume: null, onmark: null });
      }
    }
    synth = {
      getVoices: () => voices.slice(),
      speak(u) {
        queue.push(u);
        next();
      },
      cancel() {
        queue.length = 0;
        const u = cur;
        if (!u) return;
        cur = null;
        clearTimeout(u.__timer);
        if (u.__entry.t != null) u.__entry.end = performance.now();
        fire(u, "error", { error: "interrupted" });
      },
      pause() {},
      resume() {},
      get speaking() {
        return !!cur;
      },
      get pending() {
        return queue.length > 0;
      },
      paused: false,
      onvoiceschanged: null,
      addEventListener() {},
      removeEventListener() {},
    };
    window.SpeechSynthesisUtterance = Utterance;
  }
  try {
    Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
  } catch {
    /* kept */
  }

  // the time code, in the top layer so nothing in the room covers it
  const CELLS = 32;
  const CELL = 4;
  let strip = null;
  let dialogs = -1;
  // lightning while a scene is filmed (lights.js flashes the room's flash map): make.mjs films that scene again
  let flashes = 0;
  let flashing = false;
  const paint = () => {
    if (strip) {
      const f = document.querySelector(".light-flash");
      const lit = !!f && parseFloat(getComputedStyle(f).opacity) > 0.01;
      if (lit && !flashing) flashes++;
      flashing = lit;
      const v = Math.max(0, Math.round(virt() * 10)) >>> 0;
      const stops = [];
      for (let i = 0; i < CELLS; i++) {
        const on = (v >>> (CELLS - 1 - i)) & 1;
        stops.push(`${on ? "#fff" : "#000"} ${i * CELL}px ${(i + 1) * CELL}px`);
      }
      strip.style.background = `linear-gradient(to right, ${stops.join(", ")})`;
      const open = document.querySelectorAll("dialog[open]").length;
      if (open !== dialogs) {
        dialogs = open;
        try {
          strip.hidePopover();
          strip.showPopover();
        } catch {
          /* not shown yet */
        }
      }
    }
    realRaf(paint);
  };
  realRaf(paint);

  Object.defineProperty(window, "__roomgif", {
    value: Object.freeze({
      // slow the clock down by k (1 = real time); returns the virtual time of the switch
      warp(nk) {
        const v = virt();
        baseReal = realNow();
        baseVirt = v;
        k = Math.max(1e-3, Number(nk) || 1);
        return v;
      },
      now: virt,
      flashes: () => flashes,
      // the time code's top-left corner, in CSS px
      timecode(x, y) {
        if (!strip) {
          strip = document.createElement("div");
          strip.setAttribute("popover", "manual");
          strip.setAttribute("aria-hidden", "true");
          document.documentElement.append(strip);
        }
        strip.style.cssText = `position:fixed;inset:auto;left:${x}px;top:${y}px;width:${CELLS * CELL}px;height:2px;margin:0;padding:0;border:0;overflow:hidden;pointer-events:none;contain:strict`;
        dialogs = -1;
      },
    }),
  });
})();
