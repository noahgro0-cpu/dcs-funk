// Copies the browser builds of the two libraries into vendor/ so the app
// does not depend on a CDN for its own code. node tools/vendor.mjs
import { copyFileSync, mkdirSync } from 'node:fs';

const dst = new URL('../vendor/', import.meta.url);
mkdirSync(dst, { recursive: true });
copyFileSync(new URL('../node_modules/kokoro-js/dist/kokoro.web.js', import.meta.url), new URL('kokoro.web.js', dst));
copyFileSync(new URL('../node_modules/wasm-media-encoders/dist/esnext/index.mjs', import.meta.url), new URL('wasm-media-encoders.mjs', dst));
console.log('vendor/ aktualisiert');
