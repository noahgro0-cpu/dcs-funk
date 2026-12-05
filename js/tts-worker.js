// Runs the Kokoro TTS model off the main thread.
// In:  {type:'load', backend:'auto'|'wasm'} | {type:'speak', id, sentences, voice, speed}
// Out: {type:'progress', loaded, total} | {type:'ready', device} | {type:'step', id, done, count}
//      {type:'audio', id, chunks, sr} | {type:'error', id?, message}
import { KokoroTTS } from '../vendor/kokoro.web.js';

const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
let tts = null;
let queue = Promise.resolve();
const files = new Map();

function onProgress(p) {
  if (p.status !== 'progress' || !p.total) return;
  files.set(p.file, [p.loaded, p.total]);
  let loaded = 0, total = 0;
  for (const [l, t] of files.values()) { loaded += l; total += t; }
  postMessage({ type: 'progress', loaded, total });
}

async function tryLoad(device, dtype) {
  files.clear();
  const model = await KokoroTTS.from_pretrained(MODEL, { dtype, device, progress_callback: onProgress });
  // A backend can load and still produce garbage; one short phrase proves it.
  const probe = await model.generate('Radio check.', { voice: 'am_michael' });
  if (!probe.audio.length || !probe.audio.every(Number.isFinite) || probe.audio.some((v) => Math.abs(v) > 4)) {
    throw new Error('Testausgabe ungültig');
  }
  return model;
}

// Kokoro fetches each voice on first use and caches it under this exact URL.
// Fetching all offered voices up front makes every voice work offline later.
async function prefetchVoices(ids = []) {
  try {
    const cache = await caches.open('kokoro-voices');
    for (const id of ids) {
      const url = `https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/voices/${id}.bin`;
      if (await cache.match(url)) continue;
      const r = await fetch(url);
      if (r.ok) await cache.put(url, new Response(await r.arrayBuffer(), { headers: r.headers }));
    }
  } catch { /* offline or no cache: voices still load on first use */ }
}

async function load(backend, voices) {
  await loadModel(backend);
  prefetchVoices(voices);
}

async function loadModel(backend) {
  let gpu = null;
  if (backend !== 'wasm' && 'gpu' in navigator) gpu = await navigator.gpu.requestAdapter().catch(() => null);
  // A software adapter (SwiftShader) is far slower than the CPU path.
  const info = gpu?.info || {};
  if (info.isFallbackAdapter || /swiftshader/i.test(`${info.vendor} ${info.architecture} ${info.description}`)) gpu = null;
  if (gpu) {
    try {
      tts = await tryLoad('webgpu', 'fp32');
      return postMessage({ type: 'ready', device: 'webgpu' });
    } catch (e) {
      postMessage({ type: 'log', message: `Grafikkarte nicht nutzbar (${e.message}), weiter mit Prozessor.` });
    }
  }
  tts = await tryLoad('wasm', 'q8');
  postMessage({ type: 'ready', device: 'wasm' });
}

async function speak({ id, sentences, voice, speed }) {
  if (!tts) throw new Error('Das Sprachmodell ist noch nicht geladen.');
  const chunks = [];
  for (let i = 0; i < sentences.length; i++) {
    postMessage({ type: 'step', id, done: i, count: sentences.length });
    const out = await tts.generate(sentences[i], { voice, speed });
    chunks.push(out.audio);
  }
  postMessage({ type: 'audio', id, chunks, sr: 24000 }, chunks.map((c) => c.buffer));
}

self.onmessage = ({ data }) => {
  const job = data.type === 'load' ? () => load(data.backend, data.voices) : () => speak(data);
  // One job at a time: the model is not re-entrant.
  queue = queue.then(job).catch((e) => postMessage({ type: 'error', id: data.id, message: e?.message || String(e) }));
};
