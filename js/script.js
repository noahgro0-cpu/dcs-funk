// Drehbuch (script) logic: rows of text with pauses, pronunciation fixes and
// assembling rendered rows into one track. Pure functions, no DOM – tested in tools/test.mjs.
import { trimSilence } from './radio.js';

export const PAUSE_STEP = 0.5;
export const PAUSE_MAX = 10;

export const roundPause = (s) => {
  const v = Math.round((Number(String(s).replace(',', '.')) || 0) / PAUSE_STEP) * PAUSE_STEP;
  return Math.min(PAUSE_MAX, Math.max(0, v));
};
export const formatPause = (s) => `${roundPause(s).toFixed(1).replace('.', ',')} s`;
export const pauseToken = (s) => `[${formatPause(s)}]`;

// "[1,5 s]", "[2s]", "[0.5]" – a pause inside a row.
const PAUSE_RE = /\[\s*(\d+(?:[.,]\d+)?)\s*s?\s*\]/gi;

/**
 * Split a row into spoken parts and the pauses between them.
 * Returns { lead, parts: [{ text, pauseAfter }], tail } in seconds; pause tokens at the
 * very start or end of the row become lead/tail, because trimming would swallow them.
 */
export function parseRow(text) {
  const parts = [];
  let lead = 0, pending = 0, last = 0;
  const pushText = (t) => {
    const s = t.replace(/\s+/g, ' ').trim();
    if (!s) return;
    if (parts.length) parts[parts.length - 1].pauseAfter += pending; else lead += pending;
    pending = 0;
    parts.push({ text: s, pauseAfter: 0 });
  };
  for (const m of String(text ?? '').matchAll(PAUSE_RE)) {
    pushText(text.slice(last, m.index));
    pending += roundPause(m[1]);
    last = m.index + m[0].length;
  }
  pushText(String(text ?? '').slice(last));
  if (!parts.length) return { lead: 0, parts, tail: Math.min(PAUSE_MAX, lead + pending) };
  return { lead, parts, tail: pending };
}

/** Whole-word, case-insensitive replacements, e.g. Mozdok -> Moz dock, applied before speaking. */
export function applyPronunciation(text, list = []) {
  let t = String(text ?? '');
  for (const { from, to } of list) {
    const f = String(from ?? '').trim();
    if (!f) continue;
    const esc = f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    t = t.replace(new RegExp(`(?<![\\p{L}\\p{N}])${esc}(?![\\p{L}\\p{N}])`, 'giu'), String(to ?? ''));
  }
  return t;
}

/**
 * Join spoken parts with exact pauses. Parts are trimmed tightly (30 ms margin)
 * so a 1,5 s token gives about 1,5 s of silence, not 1,5 s plus breathing room.
 */
export function joinParts(parts, sr) {
  const clips = parts.map((p) => ({ x: trimSilence(p.audio, sr, 0.004, 30), gap: Math.round(sr * (p.pauseAfter || 0)) }))
    .filter((c) => c.x.length);
  const total = clips.reduce((s, c, i) => s + c.x.length + (i < clips.length - 1 ? c.gap : 0), 0);
  const out = new Float32Array(total);
  let o = 0;
  clips.forEach((c, i) => { out.set(c.x, o); o += c.x.length + (i < clips.length - 1 ? c.gap : 0); });
  return out;
}

const rmsOf = (x, a = 0, b = x.length) => {
  let s = 0;
  for (let i = a; i < b; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, b - a));
};

// Loudness of the speech only: RMS of the louder 50 % of 20 ms frames.
export function speechRms(x, sr) {
  const n = Math.max(1, Math.round(sr * 0.02)), frames = [];
  for (let i = 0; i + n <= x.length; i += n) frames.push(rmsOf(x, i, i + n));
  if (!frames.length) return rmsOf(x);
  frames.sort((a, b) => b - a);
  const top = frames.slice(0, Math.max(1, Math.ceil(frames.length / 2)));
  return Math.sqrt(top.reduce((s, v) => s + v * v, 0) / top.length);
}

/**
 * Assemble rendered rows into one track.
 * rows: [{ x: Float32Array, speechStart, speechEnd, pauseAfter (s), lead (s) }] at sr.
 * The pause is the silence between the last word of one row and the first word of the next;
 * the radio key-up and squelch around it may overlap and are mixed. Every row is brought to
 * the same speech loudness, then the whole track is scaled to a peak of `peakOut`.
 */
export function assemble(rows, sr, peakOut = 0.891) {
  if (!rows.length) return new Float32Array(0);
  const levels = rows.map((r) => speechRms(r.x.subarray(r.speechStart ?? 0, r.speechEnd ?? r.x.length), sr) || 1e-9);
  const target = Math.min(...levels.map((l, i) => l / (peakOf(rows[i].x) || 1))) * 0.9; // keep every row below clipping
  const placed = [];
  let cursor = Math.round(sr * (rows[0].lead || 0)), end = 0, prevSpeechEnd = 0;
  rows.forEach((r, i) => {
    const s0 = r.speechStart ?? 0, s1 = r.speechEnd ?? r.x.length;
    let at;
    if (i === 0) at = cursor;
    else at = prevSpeechEnd + Math.round(sr * ((rows[i - 1].pauseAfter || 0) + (r.lead || 0))) - s0;
    at = Math.max(0, at);
    placed.push({ r, at, g: target / levels[i] });
    prevSpeechEnd = at + s1;
    end = Math.max(end, at + r.x.length);
  });
  const out = new Float32Array(end);
  for (const { r, at, g } of placed) for (let i = 0; i < r.x.length; i++) out[at + i] += r.x[i] * g;
  const p = peakOf(out);
  if (p > 0) { const k = peakOut / p; for (let i = 0; i < out.length; i++) out[i] *= k; }
  return out;
}

function peakOf(x) {
  let p = 0;
  for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > p) p = a; }
  return p;
}

// Placeholders like {Rufname}: written once per Drehbuch, filled in before speaking.
const VAR_RE = /\{\s*([\p{L}\p{N}_ -]{1,30}?)\s*\}/gu;
const varKey = (name) => name.trim().toLowerCase();

/** Placeholder names used in the given texts, in order of first use (case-insensitive). */
export function findVars(texts) {
  const seen = new Map();
  for (const t of texts) for (const m of String(t ?? '').matchAll(VAR_RE)) if (!seen.has(varKey(m[1]))) seen.set(varKey(m[1]), m[1].trim());
  return [...seen.values()];
}

/** Replace {name} by its value; unknown or empty placeholders stay visible so they are noticed. */
export function fillVars(text, vars = {}) {
  const v = Object.fromEntries(Object.entries(vars).map(([k, x]) => [varKey(k), String(x ?? '').trim()]));
  return String(text ?? '').replace(VAR_RE, (m, name) => v[varKey(name)] || m);
}
