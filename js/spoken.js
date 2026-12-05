// Text preparation: what the TTS model actually gets to read.
// Pure functions, no DOM – tested in tools/test.mjs.

const DIGITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'niner'];

const digitwise = (s) => s.replace(/\D/g, '').split('').map((d) => DIGITS[+d]).join(' ');

// Kokoro reads "1-1" as "one dash one" and "270" as "two hundred seventy".
// Pilots say "one one" and "two seven zero", so those forms are rewritten.
export function toSpoken(text, { aviation = true } = {}) {
  let t = String(text ?? '')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
  if (!aviation) return t;
  // Bullseye notation 090/25 -> "zero niner zero for 25"
  t = t.replace(/(?<![\d.,])(\d{3})\s*\/\s*(\d{1,3})(?![\d])/g, (m, a, b) => `${digitwise(a)} for ${b}`);
  // Flight callsigns 1-1, 2-1-3
  t = t.replace(/(?<![\d.,-])\d(?:-\d)+(?![\d-])/g, (m) => digitwise(m));
  // Headings, bearings, squawk-like groups: three digits, or a leading zero
  t = t.replace(/(?<![\d.,])(\d{3}|0\d{1,2})(?![\d]|[.,]\d)/g, (m) => digitwise(m));
  // A lone 9 is "niner" on the radio
  t = t.replace(/(?<![\d.,])9(?![\d]|[.,]\d)/g, 'niner');
  return t;
}

// The model tokenizer truncates long input without warning, so every
// sentence is synthesised on its own. Over-long sentences split at commas.
export function splitSentences(text, maxLen = 220) {
  const parts = String(text ?? '')
    .split(/\n+|(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => /[a-z0-9]/i.test(s));
  const out = [];
  for (const p of parts) {
    if (p.length <= maxLen) { out.push(p); continue; }
    let cur = '';
    for (const piece of p.split(/(?<=[,;:])\s+/)) {
      if (cur && (cur + ' ' + piece).length > maxLen) { out.push(cur); cur = piece; }
      else cur = cur ? cur + ' ' + piece : piece;
      while (cur.length > maxLen) {
        const cut = cur.lastIndexOf(' ', maxLen) > 0 ? cur.lastIndexOf(' ', maxLen) : maxLen;
        out.push(cur.slice(0, cut).trim());
        cur = cur.slice(cut).trim();
      }
    }
    if (cur) out.push(cur);
  }
  return out;
}

// ASCII file name without spaces: safe for DCS mission files.
export function fileNameFor(text, voiceId, ext) {
  const words = String(text ?? '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().match(/[a-z0-9]+/g) || [];
  let base = words.slice(0, 6).join('_').slice(0, 40).replace(/_+$/, '') || 'funkspruch';
  const voice = String(voiceId || '').replace(/^[a-z]{2}_/, '').replace(/[^a-z0-9]/g, '');
  if (voice) base += '_' + voice;
  return `${base}.${ext}`;
}
