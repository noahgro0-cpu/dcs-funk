// Radio effect chain: turns clean TTS speech into a cockpit UHF/VHF call.
// Pure JS on Float32Arrays (no Web Audio) so the same code runs in the
// browser and in the Node tests, and the output is reproducible by seed.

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

/**
 * voice: Float32Array mono speech at srIn.
 * opts: { preset, mask, squelch, cockpit (0..1), seed }
 * Returns Float32Array mono at SR_OUT, peak at -1 dBFS.
 */
export function renderRadio(voice, srIn, opts = {}) {
  const P = PRESETS[opts.preset] || PRESETS.standard;
  const sr = srIn, rand = rng(opts.seed ?? 1);
  const cockpit = Math.min(1, Math.max(0, opts.cockpit ?? 0.3));
  const withSquelch = (opts.squelch ?? true) && P.squelch > 0;

  let v = trimSilence(Float32Array.from(voice), sr);
  if (v.length === 0) throw new Error('Die Sprachausgabe war leer.');
  scaleTo(v, 0.7);
  if (opts.mask ?? true) v = scaleTo(oxygenMask(v, sr), 0.7);

  const ms = (t) => Math.round((sr * t) / 1000);
  const keyLead = withSquelch ? ms(110) : ms(30);       // carrier open before speech
  const tail = withSquelch ? ms(70 + 200 * P.squelch) : ms(40);
  const pad = ms(40);
  // Keyed but silent before and after the words, so the first and last word are clear.
  const speechPad = ms(opts.speechPadMs ?? 500);
  const keyOn = pad, vStart = keyOn + keyLead + speechPad, keyOff = vStart + v.length + speechPad;
  const n = keyOff + tail + pad;
  const x = new Float32Array(n);
  x.set(v, vStart);

  // Engine and wind noise picked up by the pilot's mic while keyed.
  if (cockpit > 0) {
    const rum = new Float32Array(n);
    let last = 0;
    for (let i = keyOn; i < keyOff; i++) { last = 0.985 * last + 0.15 * (rand() * 2 - 1); rum[i] = last; }
    biquad(rum, sr, 'lp', 900); biquad(rum, sr, 'hp', 120);
    const g = (0.25 * cockpit) / (peak(rum) || 1);
    for (let i = keyOn; i < keyOff; i++) x[i] += rum[i] * g;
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
  return scaleTo(resample(x, sr, SR_OUT), PEAK_OUT);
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
