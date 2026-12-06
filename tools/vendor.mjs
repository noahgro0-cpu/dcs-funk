// Copies the browser builds of the two libraries into vendor/ so the app
// does not depend on a CDN for its own code. node tools/vendor.mjs
import { copyFileSync, mkdirSync } from 'node:fs';

const dst = new URL('../vendor/', import.meta.url);
mkdirSync(dst, { recursive: true });
copyFileSync(new URL('../node_modules/kokoro-js/dist/kokoro.web.js', import.meta.url), new URL('kokoro.web.js', dst));
copyFileSync(new URL('../node_modules/wasm-media-encoders/dist/esnext/index.mjs', import.meta.url), new URL('wasm-media-encoders.mjs', dst));
// Piper voices: ONNX runtime (its .wasm comes from jsDelivr, see tts-worker.js) and espeak-ng phonemes.
copyFileSync(new URL('../node_modules/onnxruntime-web/dist/ort.wasm.min.mjs', import.meta.url), new URL('ort.wasm.min.mjs', dst));
copyFileSync(new URL('../node_modules/phonemizer/dist/phonemizer.js', import.meta.url), new URL('phonemizer.js', dst));
console.log('vendor/ aktualisiert');
