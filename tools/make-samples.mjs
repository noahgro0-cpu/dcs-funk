// Renders listening samples into samples/ with the same code the web app uses.
// node tools/make-samples.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { KokoroTTS } from 'kokoro-js';
import * as encoders from 'wasm-media-encoders';
import { toSpoken, splitSentences, fileNameFor } from '../js/spoken.js';
import { renderRadio, joinChunks, SR_OUT } from '../js/radio.js';
import { encode } from '../js/audio-io.js';

const out = new URL('../samples/', import.meta.url);
mkdirSync(out, { recursive: true });
const tts = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', { dtype: 'q8', device: 'cpu' });

const jobs = [
  ['Viper 1-2, tally two bandits, nose 20 miles, hot. Engaging.', 'am_michael', 'standard', true],
  ['Fox 2! Splash one. Viper 1-2 is bingo fuel, RTB.', 'am_fenrir', 'klar', true],
  ['Darkstar, Viper 1-1, request picture.', 'bm_george', 'standard', true],
  ['Viper 1-1, bandit bullseye 090/25, angels 15, hot. Break right, break right!', 'am_puck', 'schwach', true],
  ['Two, spike, 270. Defending.', 'am_michael', 'leicht', false],
];
for (const [text, voice, preset, mask] of jobs) {
  const chunks = [];
  for (const s of splitSentences(toSpoken(text))) chunks.push((await tts.generate(s, { voice, speed: 1.1 })).audio);
  const pcm = renderRadio(joinChunks(chunks, 24000), 24000, { preset, mask, squelch: true, cockpit: 0.3, seed: 1 });
  const name = `${preset}_${fileNameFor(text, voice, 'ogg')}`;
  writeFileSync(new URL(name, out), await encode('ogg', pcm, SR_OUT, encoders));
  console.log(name, (pcm.length / SR_OUT).toFixed(1) + 's');
}
