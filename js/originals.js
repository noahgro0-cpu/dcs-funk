import { trimSilence } from './radio.js';

const DIGIT = /^digit:([0-9])$/;
const WAV = /^(?:[^/\\]+\/)?[^/\\]+\.wav$/i;
export const MAX_CLIPS = 60;

export function cleanClipIds(ids) {
  return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string' && (DIGIT.test(id) || WAV.test(id))).slice(0, MAX_CLIPS) : [];
}

export function indexPlayerFiles(files) {
  const entries = new Map();
  for (const file of files) {
    const parts = file.webkitRelativePath.split('/');
    const player = parts.findLastIndex((part) => part.toLowerCase() === 'player');
    if (player === -1) continue;
    const path = parts.slice(player + 1).join('/');
    if (!WAV.test(path)) continue;
    const id = path.toLowerCase();
    if (entries.has(id)) throw new Error('Bitte nur einen einzelnen Player-Ordner auswählen.');
    entries.set(id, { path, file });
  }
  if (!entries.has('callsign/dodge.wav') || !entries.has('messages/ip inbound.wav')) {
    throw new Error('Bitte den Player-Ordner aus dem englischen Funkarchiv auswählen.');
  }
  return entries;
}

export function resolveClip(ids, index, entries) {
  const id = ids[index];
  const digit = DIGIT.exec(id)?.[1];
  if (digit === undefined) return entries.get(id);
  const previous = DIGIT.test(ids[index - 1] ?? '');
  const next = DIGIT.test(ids[index + 1] ?? '');
  const position = next ? (previous ? 'continue' : 'begin') : 'end';
  for (const variant of [position, 'end', 'continue', 'begin']) {
    const match = entries.get(`digits/${digit}-${variant}.wav`);
    if (match) return match;
  }
}

export function clipLabel(id, entries) {
  return DIGIT.exec(id)?.[1] ?? (entries.get(id)?.path || id).split('/').pop().replace(/\.wav$/i, '').replaceAll('_', ' ');
}

export function joinOriginalClips(clips, sr) {
  const trimmed = clips.map((x) => trimSilence(x, sr, 0.007, 18)).filter((x) => x.length);
  if (!trimmed.length) return new Float32Array();
  const pause = Math.round(sr * 0.025);
  const out = new Float32Array(trimmed.reduce((sum, x) => sum + x.length, pause * (trimmed.length - 1)));
  let offset = 0;
  for (const x of trimmed) {
    out.set(x, offset);
    const fade = Math.max(1, Math.min(Math.floor(x.length / 2), Math.round(sr * 0.004)));
    for (let i = 0; i < fade; i++) {
      out[offset + i] *= i / fade;
      out[offset + x.length - 1 - i] *= i / fade;
    }
    offset += x.length + pause;
  }
  return out;
}

async function openLibrary() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('funk-originale', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('library');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function originalLibrary(entries) {
  const db = await openLibrary();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('library', entries ? 'readwrite' : 'readonly');
      const store = tx.objectStore('library');
      const request = entries ? store.put([...entries], 'player') : store.get('player');
      tx.oncomplete = () => resolve(entries ? entries : new Map(request.result || []));
      tx.onabort = () => reject(tx.error || new Error('Speichervorgang abgebrochen'));
    });
  } finally {
    db.close();
  }
}
