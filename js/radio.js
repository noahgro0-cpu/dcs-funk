// Radio effect chain: turns clean TTS speech into a cockpit UHF/VHF call.
// Pure JS on Float32Arrays (no Web Audio) so the same code runs in the
// browser and in the Node tests, and the output is reproducible by seed.

import { DCS_PROFILE_DB } from './dcs-profile.js';

export const SR_OUT = 44100;
const PEAK_OUT = 0.891; // -1 dBFS

export const PRESETS = {
  klar:     { label: 'Klar',     hint: 'Flügelmann in Formation, starkes Signal',
              lo: 320, hi: 3200, drive: 2.2, hiss: 0.010, fade: 0,    crackle: 0,   squelch: 0.30, click: 1 },
  standard: { label: 'Standard', hint: 'Typischer Funk zwischen Flugzeugen',
              lo: 380, hi: 2900, drive: 3.4, hiss: 0.028, fade: 0.18, crackle: 0.3, squelch: 0.38, click: 1 },
  schwach:  { label: 'Schwach',  hint: 'Grosse Distanz, Rauschen und Aussetzer',
              lo: 480, hi: 2500, drive: 4.6, hiss: 0.070, fade: 0.55, crackle: 1.2, squelch: 0.45, click: 1 },
  leicht:   { label: 'Leicht',   hint: 'Nur Klangfärbung – falls DCS selbst Funk-Effekte hinzufügt',
              lo: 220, hi: 4800, drive: 1.4, hiss: 0,     fade: 0,    crackle: 0,   squelch: 0,    click: 0 },
  dcs:      { label: 'DCS',      hint: 'Klang der Pilotenstimme im Spiel, aus Originalaufnahmen gemessen – ohne Maske, Sendeklick und Cockpitlärm',
              profile: true, drive: 0, hiss: 0, fade: 0, crackle: 0, squelch: 0, click: 0 },
};

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// RBJ audio-EQ-cookbook biquad, filtered in place.
export function biquad(x, sr, type, f, q = Math.SQRT1_2, gainDb = 0) {
  const w = (2 * Math.PI * Math.min(f, sr * 0.45)) / sr;
  const cw = Math.cos(w), al = Math.sin(w) / (2 * q), A = 10 ** (gainDb / 40);
  let b0, b1, b2, a0, a1, a2;
  if (type === 'lp') { b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = b0; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; }
  else if (type === 'hp') { b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = b0; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; }
  else if (type === 'peak') { b0 = 1 + al * A; b1 = -2 * cw; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cw; a2 = 1 - al / A; }
  else throw new Error(`unknown filter ${type}`);
  b0 /= a0; b1 /= a0; b2 /= a0; a1 /= a0; a2 /= a0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const xi = x[i];
    const y = b0 * xi + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = xi; y2 = y1; y1 = y;
    x[i] = y;
  }
  return x;
}

const bandpass = (x, sr, lo, hi) => {
  biquad(x, sr, 'hp', lo); biquad(x, sr, 'hp', lo);
  biquad(x, sr, 'lp', hi); biquad(x, sr, 'lp', hi);
  return x;
};

export function peak(x) {
  let p = 0;
  for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > p) p = a; }
  return p;
}

function scaleTo(x, target) {
  const p = peak(x);
  if (p > 0) { const g = target / p; for (let i = 0; i < x.length; i++) x[i] *= g; }
  return x;
}

// Kokoro pads its output with silence; radio calls start and stop tight.
// Low threshold and wide margin: soft word endings (s, t, f) must survive.
export function trimSilence(x, sr, thr = 0.004, marginMs = 120) {
  let s = 0, e = x.length - 1;
  while (s < x.length && Math.abs(x[s]) < thr) s++;
  while (e > s && Math.abs(x[e]) < thr) e--;
  if (s >= e) return new Float32Array(0);
  const m = Math.round((sr * marginMs) / 1000);
  return x.slice(Math.max(0, s - m), Math.min(x.length, e + m + 1));
}

function compress(x, sr, thrDb = -26, ratio = 6, attMs = 2, relMs = 90) {
  const at = Math.exp(-1 / ((sr * attMs) / 1000)), rt = Math.exp(-1 / ((sr * relMs) / 1000));
  let env = 0;
  for (let i = 0; i < x.length; i++) {
    const a = Math.abs(x[i]);
    env = a > env ? at * env + (1 - at) * a : rt * env + (1 - rt) * a;
    const over = 20 * Math.log10(env + 1e-9) - thrDb;
    if (over > 0) x[i] *= 10 ** ((-over * (1 - 1 / ratio)) / 20);
  }
  return x;
}

const softClip = (x, drive) => {
  const n = Math.tanh(drive);
  for (let i = 0; i < x.length; i++) x[i] = Math.tanh(drive * x[i]) / n;
  return x;
};

// Oxygen mask: a short tube in front of the mic gives a hollow, boxy tone.
function oxygenMask(x, sr) {
  const d = Math.round(sr * 0.00105);
  const y = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) y[i] = x[i] + (i >= d ? 0.38 * y[i - d] : 0);
  biquad(y, sr, 'peak', 1150, 1.3, 5);
  biquad(y, sr, 'lp', 4200);
  return y;
}

// Slowly wandering value in [0,1] for signal fading.
function wander(n, sr, rand, rateHz) {
  const out = new Float32Array(n), step = Math.max(1, Math.round(sr / rateHz));
  let a = rand(), b = rand();
  for (let i = 0; i < n; i++) {
    if (i % step === 0) { a = b; b = rand(); }
    const t = (i % step) / step, s = t * t * (3 - 2 * t);
    out[i] = a + (b - a) * s;
  }
  return out;
}

// Cubic (Catmull-Rom) resampling; the signal is band-limited far below
// either Nyquist, so this is clean enough.
export function resample(x, srIn, srOut) {
  if (srIn === srOut) return x.slice();
  const n = Math.floor((x.length * srOut) / srIn), out = new Float32Array(n), r = srIn / srOut;
  const at = (i) => x[Math.min(x.length - 1, Math.max(0, i))];
  for (let j = 0; j < n; j++) {
    const p = j * r, i = Math.floor(p), t = p - i;
    const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
    out[j] = p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
  }
  return out;
}

// In-place radix-2 FFT (n a power of two).
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (-2 * Math.PI) / len, wr0 = Math.cos(a), wi0 = Math.sin(a);
    for (let i = 0; i < n; i += len) {
      let wr = 1, wi = 0;
      for (let k = 0; k < len / 2; k++) {
        const u = i + k, v = u + len / 2;
        const vr = re[v] * wr - im[v] * wi, vi = re[v] * wi + im[v] * wr;
        re[v] = re[u] - vr; im[v] = im[u] - vi; re[u] += vr; im[u] += vi;
        [wr, wi] = [wr * wr0 - wi * wi0, wr * wi0 + wi * wr0];
      }
    }
  }
}

// Long-term spectrum (power per bin) of the louder 70 % of frames, i.e. speech, not pauses.
function ltas(x, N, hop, win) {
  const frames = [];
  for (let s = 0; s + N <= x.length; s += hop) {
    const re = new Float64Array(N), im = new Float64Array(N);
    let e = 0;
    for (let i = 0; i < N; i++) { re[i] = x[s + i] * win[i]; e += re[i] * re[i]; }
    fft(re, im);
    const p = new Float64Array(N / 2 + 1);
    for (let k = 0; k <= N / 2; k++) p[k] = re[k] * re[k] + im[k] * im[k];
    frames.push([e, p]);
  }
  const keep = frames.sort((a, b) => b[0] - a[0]).slice(0, Math.max(1, Math.ceil(frames.length * 0.7)));
  const out = new Float64Array(N / 2 + 1).fill(1e-12);
  for (const [, p] of keep) for (let k = 0; k <= N / 2; k++) out[k] += p[k];
  return out;
}

// Average over ±1/12 octave around each bin.
function smoothOct(p, frac = 6) {
  const out = new Float64Array(p.length);
  const half = 2 ** (1 / (2 * frac));
  for (let k = 0; k < p.length; k++) {
    const lo = Math.ceil(k / half), hi = Math.min(p.length - 1, Math.floor(k * half));
    let s = 0, c = 0;
    for (let j = lo; j <= hi; j++) { s += p[j]; c++; }
    out[k] = c ? s / c : p[k];
  }
  return out;
}

/**
 * Equalise speech so its average spectrum matches the measured DCS pilot voice
 * (DCS_PROFILE_DB, 2048-point FFT at 44.1 kHz). x must be at 44.1 kHz.
 */
export function matchProfile(x, profileDb = DCS_PROFILE_DB) {
  const N = 2048, hop = 512, sr = SR_OUT, bins = N / 2 + 1, binHz = sr / N;
  if (x.length < N) return x.slice();
  const win = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  const src = smoothOct(ltas(x, N, hop, win));
  const tgt = profileDb.map((d) => 10 ** (d / 10));
  let ss = 0, ts = 0;
  for (let k = 0; k < bins; k++) { ss += src[k]; ts += tgt[k]; }
  const gain = new Float64Array(bins);
  let gmax = 0;
  for (let k = 0; k < bins; k++) {
    gain[k] = Math.sqrt((tgt[k] / ts) / (src[k] / ss));
    const hz = k * binHz;
    if (hz >= 200 && hz <= 5000 && gain[k] > gmax) gmax = gain[k];
  }
  // Normalise in the speech band only; outside it both spectra are near zero and the ratio is noise.
  for (let k = 0; k < bins; k++) gain[k] = Math.min(1, Math.max(1e-3, gain[k] / gmax));

  // Overlap-add with Hann analysis and synthesis windows, normalised by the summed window².
  const pad = N, y = new Float64Array(x.length + 2 * pad), norm = new Float64Array(x.length + 2 * pad);
  const xp = new Float64Array(x.length + 2 * pad); xp.set(x, pad);
  for (let s = 0; s + N <= xp.length; s += hop) {
    const re = new Float64Array(N), im = new Float64Array(N);
    for (let i = 0; i < N; i++) re[i] = xp[s + i] * win[i];
    fft(re, im);
    for (let k = 0; k < N; k++) { const g = gain[k <= N / 2 ? k : N - k]; re[k] *= g; im[k] *= -g; }
    fft(re, im); // inverse via conjugation: ifft(X) = conj(fft(conj(X))) / N
    for (let i = 0; i < N; i++) { y[s + i] += (re[i] / N) * win[i]; norm[s + i] += win[i] * win[i]; }
  }
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) { const w = norm[i + pad]; out[i] = w > 1e-6 ? y[i + pad] / w : 0; }
  return out;
}

/**
 * voice: Float32Array mono speech at srIn.
 * opts: { preset, mask, squelch, cockpit (0..1), seed,
 *         padStartMs/padEndMs (keyed silence around the words, default speechPadMs ?? 500),
 *         edgeMs (unkeyed silence at both ends, default 40) }
 * Returns Float32Array mono at SR_OUT, peak at -1 dBFS, with .speechStart/.speechEnd
 * (sample positions of the first and last word) so a script can place pauses exactly.
 */
export function renderRadio(voice, srIn, opts = {}) {
  const P = PRESETS[opts.preset] || PRESETS.standard;
  const sr = srIn, rand = rng(opts.seed ?? 1);
  const cockpit = Math.min(1, Math.max(0, opts.cockpit ?? 0.3));
  const withSquelch = (opts.squelch ?? true) && P.squelch > 0;

  let v = trimSilence(Float32Array.from(voice), sr);
  // Where the words begin and end inside v (trimSilence leaves a margin around them).
  let on = 0, off = v.length - 1;
  while (on < v.length && Math.abs(v[on]) < 0.004) on++;
  while (off > on && Math.abs(v[off]) < 0.004) off--;
  if (v.length === 0) throw new Error('Die Sprachausgabe war leer.');
  scaleTo(v, 0.7);
  // The measured DCS curve already contains the in-game colouring; a mask on top would double it.
  if ((opts.mask ?? true) && !P.profile) v = scaleTo(oxygenMask(v, sr), 0.7);

  const ms = (t) => Math.round((sr * t) / 1000);
  const keyLead = withSquelch ? ms(110) : ms(30);       // carrier open before speech
  const tail = withSquelch ? ms(70 + 200 * P.squelch) : ms(40);
  const pad = ms(opts.edgeMs ?? 40);
  // Keyed but silent before and after the words, so the first and last word are clear.
  const padStart = ms(opts.padStartMs ?? opts.speechPadMs ?? 500), padEnd = ms(opts.padEndMs ?? opts.speechPadMs ?? 500);
  const keyOn = pad, vStart = keyOn + keyLead + padStart, keyOff = vStart + v.length + padEnd;
  const mark = (y) => Object.assign(y, { speechStart: Math.round(((vStart + on) * SR_OUT) / sr), speechEnd: Math.round(((vStart + off) * SR_OUT) / sr) });
  const n = keyOff + tail + pad;
  const x = new Float32Array(n);
  x.set(v, vStart);

  // Engine and wind noise picked up by the pilot's mic while keyed.
  if (cockpit > 0 && !P.profile) {
    const rum = new Float32Array(n);
    let last = 0;
    for (let i = keyOn; i < keyOff; i++) { last = 0.985 * last + 0.15 * (rand() * 2 - 1); rum[i] = last; }
    biquad(rum, sr, 'lp', 900); biquad(rum, sr, 'hp', 120);
    const g = (0.25 * cockpit) / (peak(rum) || 1);
    for (let i = keyOn; i < keyOff; i++) x[i] += rum[i] * g;
  }

  if (P.profile) {
    // As heard in the game recordings: no saturation, hiss or fading, only their frequency curve.
    scaleTo(x, 0.8);
    return mark(scaleTo(matchProfile(resample(x, sr, SR_OUT)), PEAK_OUT));
  }

  // Mic preamp and transmitter: saturation, then heavy compression.
  softClip(x, P.drive);
  compress(x, sr);
  scaleTo(x, 0.8);

  // Receiver side: channel hiss, fading and crackle while the carrier is up.
  if (P.hiss > 0) for (let i = keyOn; i < keyOff; i++) x[i] += P.hiss * (rand() * 2 - 1);
  if (P.fade > 0) {
    const w = wander(n, sr, rand, 4), w2 = wander(n, sr, rand, 0.7);
    for (let i = keyOn; i < keyOff; i++) x[i] *= 1 - P.fade * 0.6 * w[i] * w2[i];
    if (P.fade > 0.4) {
      const drops = Math.round(((keyOff - keyOn) / sr) * P.fade * 1.2);
      for (let k = 0; k < drops; k++) {
        const s = vStart + Math.floor(rand() * v.length), len = ms(25 + rand() * 60);
        for (let i = s; i < Math.min(keyOff, s + len); i++) {
          const t = (i - s) / len;
          x[i] *= 1 - 0.85 * Math.sin(Math.PI * t);
        }
      }
    }
  }
  if (P.crackle > 0) {
    const count = Math.round(((keyOff - keyOn) / sr) * P.crackle * 3);
    for (let k = 0; k < count; k++) {
      const s = keyOn + Math.floor(rand() * (keyOff - keyOn)), len = ms(2 + rand() * 7), a = 0.15 + rand() * 0.35;
      for (let i = s; i < Math.min(n, s + len); i++) x[i] += a * (rand() * 2 - 1) * (1 - (i - s) / len);
    }
  }

  if (withSquelch) {
    // Key-up thump, then the carrier hiss right away.
    for (let i = 0; i < ms(6); i++) x[keyOn + i] += P.click * 0.6 * Math.exp(-i / ms(1.2)) * (i % 2 ? -1 : 1);
    for (let i = keyOn; i < vStart; i++) x[i] += Math.max(P.hiss, 0.02) * (rand() * 2 - 1);
    // Squelch tail: the short "kssht" burst when the other pilot lets go of the button.
    const amp = 0.25 + 0.5 * P.squelch, att = ms(4), rel = ms(35);
    for (let i = 0; i < tail; i++) {
      const env = Math.min(1, i / att) * (i > tail - rel ? (tail - i) / rel : 1);
      x[keyOff + i] += amp * env * (rand() * 2 - 1);
    }
  }

  // Saturate before the receiver filter: clipping after it would create
  // new low difference tones that a real radio never passes.
  softClip(x, 1.6);
  bandpass(x, sr, P.lo, P.hi);
  biquad(x, sr, 'peak', 1800, 1, 4);
  scaleTo(x, PEAK_OUT);
  return mark(scaleTo(resample(x, sr, SR_OUT), PEAK_OUT));
}

// Join several synthesised sentences with short breaths in between.
export function joinChunks(chunks, sr, gapMs = 140) {
  const trimmed = chunks.map((c) => trimSilence(c, sr)).filter((c) => c.length);
  const gap = Math.round((sr * gapMs) / 1000);
  const total = trimmed.reduce((s, c) => s + c.length, 0) + gap * Math.max(0, trimmed.length - 1);
  const out = new Float32Array(total);
  let o = 0;
  trimmed.forEach((c, i) => { out.set(c, o); o += c.length + (i < trimmed.length - 1 ? gap : 0); });
  return out;
}
