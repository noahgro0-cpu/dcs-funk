// File encoding. WAV is written here; OGG Vorbis and MP3 use the
// wasm-media-encoders module, passed in so Node and browser share the code.

export const FORMATS = {
  ogg: { label: 'OGG', mime: 'audio/ogg', hint: 'Empfohlen für DCS: klein, wird vom Missionseditor gelesen' },
  wav: { label: 'WAV', mime: 'audio/wav', hint: 'Unkomprimiert, funktioniert in DCS immer' },
  mp3: { label: 'MP3', mime: 'audio/mpeg', hint: 'Für andere Programme – DCS liest MP3 nicht' },
};

export function encodeWav(samples, sr) {
  const n = samples.length, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Uint8Array(buf);
}

export async function encode(kind, samples, sr, encoders) {
  if (kind === 'wav') return encodeWav(samples, sr);
  let enc;
  if (kind === 'ogg') {
    enc = await encoders.createOggEncoder();
    enc.configure({ channels: 1, sampleRate: sr, vbrQuality: 5 });
  } else if (kind === 'mp3') {
    enc = await encoders.createMp3Encoder();
    enc.configure({ channels: 1, sampleRate: sr, bitrate: 128 });
  } else throw new Error(`Unbekanntes Format: ${kind}`);
  // The encoder reuses its output buffer, so each part is copied.
  const parts = [], step = 16384;
  for (let i = 0; i < samples.length; i += step) parts.push(enc.encode([samples.subarray(i, i + step)]).slice());
  parts.push(enc.finalize().slice());
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
