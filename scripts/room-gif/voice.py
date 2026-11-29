# /// script
# requires-python = "==3.12.*"
# dependencies = [
#   "kokoro==0.9.4",
#   "pyworld==0.3.5",
#   "setuptools<81",
#   "soundfile",
#   "numpy",
#   "en_core_web_sm @ https://github.com/explosion/spacy-models/releases/download/en_core_web_sm-3.8.0/en_core_web_sm-3.8.0-py3-none-any.whl",
# ]
# ///
"""GRIMBYTE's voice for the videos (make.mjs runs it with uv: uv run --script scripts/room-gif/voice.py).

Kokoro (hexgrad/Kokoro-82M, an open-source speech model: model, voices and code under Apache 2.0) says each line, and
a robot effect makes him the old machine in the PC: the WORLD vocoder (pyworld) says it again with a flatter, buzzier
pitch, a ring modulator adds the hum, a short comb the small metal box, and the sound is kept in the band an old PC's
speaker has. Its recordings may be published, unlike Apple's system voices (the site's GRIMBYTE on a Mac is Apple's
Fred, whose licence allows it for personal, non-commercial use only).

Reads a JSON list of lines from stdin, [{ "text", "voice", "speed", "out" }], writes each as a WAV (24 kHz) to its
"out", and prints a JSON list, one per line: { "ms": its length, "words": [{ "from", "t" }] }, where each word starts
in the text (a character index) and when it is said (s from the file's start).
"""
import json
import re
import sys
import warnings

import numpy as np

warnings.filterwarnings("ignore")

REPO = "hexgrad/Kokoro-82M"
REVISION = "f3ff3571791e39611d31c381e3a41a3af07b4987"  # the model and voices this was tuned on
SR = 24000

# the robot: how much of his own pitch movement he keeps (in octaves, around `center` times his median pitch), how
# buzzy his voiced sounds are (the vocoder's aperiodicity, scaled), the ring modulator's depth and rate, the box's
# delay and feedback, the speaker's band, a little presence and a soft clip
ROBOT = dict(keep=0.3, center=0.9, buzz=0.35, ring=0.25, fring=55.0, box_ms=4.6, box=0.3, lo=140.0, hi=7000.0, presence=2.5, drive=1.5)


def band(x, lo, hi, soft=0.35):
    """zero-phase band-limit, with a raised-cosine skirt `soft` octaves wide at each edge"""
    n = len(x)
    f = np.fft.rfftfreq(2 * n, 1 / SR)
    lf = np.log2(np.maximum(f, 1e-3))
    a = np.clip((lf - np.log2(lo)) / soft + 0.5, 0, 1)
    b = np.clip((np.log2(hi) - lf) / soft + 0.5, 0, 1)
    g = (0.5 - 0.5 * np.cos(np.pi * a)) * (0.5 - 0.5 * np.cos(np.pi * b))
    return np.fft.irfft(np.fft.rfft(x, 2 * n) * g)[:n]


def bell(x, f0, gain_db, q):
    """zero-phase peaking bell"""
    n = len(x)
    f = np.fft.rfftfreq(2 * n, 1 / SR)
    w = np.log2(np.maximum(f, 1e-3) / f0) * q * 2
    return np.fft.irfft(np.fft.rfft(x, 2 * n) * 10 ** (gain_db / 20 * np.exp(-(w**2) / 2)))[:n]


def comb(x, ms, fb):
    """a feedback comb: resonances every 1000/ms Hz, the voice in a small metal box"""
    d = max(1, round(SR * ms / 1000))
    y = np.copy(x)
    for k in range(d, len(y), d):
        e = min(len(y), k + d)
        y[k:e] += fb * y[k - d : e - d]
    return y


def robot(x, keep, center, buzz, ring, fring, box_ms, box, lo, hi, presence, drive):
    import pyworld as pw

    x = x.astype(np.float64)
    f0, t = pw.harvest(x, SR, f0_floor=55.0, f0_ceil=420.0, frame_period=5.0)
    sp = pw.cheaptrick(x, f0, t, SR)
    ap = pw.d4c(x, f0, t, SR)
    v = f0 > 0
    m = float(np.median(f0[v])) if v.any() else 110.0
    f0 = np.where(v, center * m * (np.where(v, f0, m) / m) ** keep, 0.0)
    ap = np.where(v[:, None], ap * buzz, ap)
    y = pw.synthesize(f0, sp, ap, SR, frame_period=5.0)[: len(x)]
    y = np.pad(y, (0, len(x) - len(y)))
    y *= (1 - ring) + ring * np.sin(2 * np.pi * fring * np.arange(len(y)) / SR)
    y = bell(band(comb(y, box_ms, box), lo, hi), 2200, presence, 1.2)
    return np.tanh(drive * y / (np.abs(y).max() + 1e-9)) / np.tanh(drive)


def level(y):
    """trimmed to the sound (20 ms before it, 80 ms after for the box's ring), its talk at -18 dBFS RMS, peaks under
    -1 dBFS; returns the samples and how much was cut from the front (s)"""
    B = SR // 200
    p = np.array([np.mean(y[i : i + B] ** 2) for i in range(0, len(y), B)]) + 1e-12
    db = 10 * np.log10(p / p.max())
    on = np.flatnonzero(db > -50)
    a = max(0, on[0] * B - SR // 50)
    b = min(len(y), (on[-1] + 1) * B + SR * 8 // 100)
    y = y[a:b]
    talk = p[db > -40].mean()
    y = y * 10 ** (-18 / 20) / np.sqrt(talk)
    y *= min(1.0, 10 ** (-1 / 20) / np.abs(y).max())
    return y.astype(np.float32), a / SR


def words(text, tokens):
    """each token that is a word: where it starts in the text, and when it is said"""
    out = []
    at = 0
    for tok, ts in tokens:
        if ts is None or not re.search(r"[A-Za-z0-9]", tok):
            continue
        i = text.find(tok, at)
        if i < 0:
            i = text.lower().find(tok.lower(), at)
        if i < 0:
            continue
        out.append({"from": i, "t": ts})
        at = i + len(tok)
    return out


def main():
    lines = json.load(sys.stdin)
    # the libraries' own chatter goes to stderr: stdout carries the answer only
    out, sys.stdout = sys.stdout, sys.stderr
    import soundfile as sf
    import torch
    from huggingface_hub import hf_hub_download
    from kokoro import KModel, KPipeline

    get = lambda f: hf_hub_download(REPO, f, revision=REVISION)
    model = KModel(repo_id=REPO, config=get("config.json"), model=get("kokoro-v1_0.pth")).eval()
    pipes = {}
    done = []
    for line in lines:
        voice = line["voice"]
        pipe = pipes.setdefault(voice[0], KPipeline(lang_code=voice[0], repo_id=REPO, model=model))
        # Kokoro's vocoder adds noise: seeded, a line comes out the same every time
        torch.manual_seed(0)
        audio, tokens, off = [], [], 0.0
        for r in pipe(line["text"], voice=get(f"voices/{voice}.pt"), speed=line.get("speed", 1.0)):
            a = r.audio.numpy()
            tokens += [(t.text, None if t.start_ts is None else off + t.start_ts) for t in r.tokens]
            audio.append(a)
            off += len(a) / SR
        y, cut = level(robot(np.concatenate(audio), **ROBOT))
        sf.write(line["out"], y, SR, subtype="FLOAT")
        w = [{"from": x["from"], "t": round(max(0.0, x["t"] - cut), 4)} for x in words(line["text"], tokens)]
        done.append({"ms": round(1000 * len(y) / SR, 1), "words": w})
    json.dump(done, out)


if __name__ == "__main__":
    main()
