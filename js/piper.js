// Piper (VITS) voices: text -> espeak-ng phonemes -> phoneme ids, the same way
// piper-tts does it in Python. Pure functions, no DOM – tested in tools/test.mjs.

const BASE = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/libritts_r/medium/';
export const PIPER_MODEL = {
  onnx: BASE + 'en_US-libritts_r-medium.onnx',
  config: BASE + 'en_US-libritts_r-medium.onnx.json',
  bytes: 78580914, // for the progress bar before the server sends a length
};

// Voice ids in the app look like "piper:182" (speaker index in the multi-speaker model).
export const isPiper = (voice) => /^piper:\d+$/.test(voice);
export const piperSpeaker = (voice) => Number(voice.slice(6));

// espeak-ng speaks clause by clause and piper keeps each clause's terminator as a
// "phoneme"; after , : ; it also adds a space. The browser build of espeak drops
// punctuation, so the text is split into clauses here and the marks are put back.
export async function phonemizeSentence(text, phonemize, lang = 'en-us') {
  let out = '';
  for (const m of String(text).matchAll(/([^,;:.!?]*)([,;:.!?]*)/g)) {
    const [, words, marks] = m;
    if (!words.trim() && !marks) continue;
    if (words.trim()) out += (await phonemize(words.trim(), lang)).join(' ');
    if (marks) {
      const term = marks[0];
      out += term + (',:;'.includes(term) ? ' ' : '');
    } else out += ' ';
  }
  return out.trim();
}

// ^ _ p1 _ p2 _ … $  — every phoneme (one Unicode code point after NFD) followed by the pad id.
export function phonemesToIds(phonemes, idMap) {
  const ids = [...idMap['^'], ...idMap['_']];
  for (const ch of phonemes.normalize('NFD')) {
    const id = idMap[ch];
    if (!id) continue; // piper skips unknown phonemes too
    ids.push(...id, ...idMap['_']);
  }
  ids.push(...idMap['$']);
  return ids;
}
