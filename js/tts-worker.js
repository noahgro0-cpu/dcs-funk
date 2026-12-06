// Runs the speech models off the main thread: Kokoro (loaded at start) and
// Piper (loaded on first use of a "piper:<speaker>" voice).
// In:  {type:'load', backend:'auto'|'wasm'} | {type:'speak', id, sentences, voice, speed}
// Out: {type:'progress', loaded, total} | {type:'ready', device} | {type:'step', id, done, count}
//      {type:'audio', id, chunks, sr} | {type:'error', id?, message}
import { KokoroTTS } from '../vendor/kokoro.web.js';
import { PIPER_MODEL, isPiper, piperSpeaker, phonemizeSentence, phonemesToIds } from './piper.js';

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

/* ---------- Piper ---------- */
let piper = null; // { ort, session, config, phonemize }

// Download once with progress, then serve from the Cache API (offline later).
async function cachedBytes(url, expected) {
  const cache = await caches.open('piper-models').catch(() => null);
  const hit = await cache?.match(url);
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Download fehlgeschlagen (${r.status})`);
  const total = Number(r.headers.get('content-length')) || expected || 0;
  const reader = r.body.getReader(), parts = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); loaded += value.length;
    if (expected) postMessage({ type: 'progress', loaded, total: Math.max(total, loaded) });
  }
  const bytes = new Uint8Array(loaded);
  let o = 0; for (const p of parts) { bytes.set(p, o); o += p.length; }
  await cache?.put(url, new Response(bytes)).catch(() => {});
  return bytes;
}

async function loadPiper() {
  if (piper) return piper;
  const ort = await import('../vendor/ort.wasm.min.mjs');
  // The 11 MB runtime comes from jsDelivr in exactly the bundled version (cached by sw.js).
  ort.env.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ort.env.versions.web}/dist/`;
  const { phonemize } = await import('../vendor/phonemizer.js');
  const config = JSON.parse(new TextDecoder().decode(await cachedBytes(PIPER_MODEL.config)));
  const model = await cachedBytes(PIPER_MODEL.onnx, PIPER_MODEL.bytes);
  const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
  piper = { ort, session, config, phonemize };
  postMessage({ type: 'piper-ready' });
  return piper;
}

async function piperSay(text, speaker, speed) {
  const { ort, session, config, phonemize } = await loadPiper();
  const ids = phonemesToIds(await phonemizeSentence(text, phonemize, config.espeak.voice), config.phoneme_id_map);
  const inf = config.inference;
  const feeds = {
    input: new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]),
    input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
    scales: new ort.Tensor('float32', Float32Array.from([inf.noise_scale, inf.length_scale / speed, inf.noise_w]), [3]),
    sid: new ort.Tensor('int64', BigInt64Array.from([BigInt(speaker)]), [1]),
  };
  const { output } = await session.run(feeds);
  return { audio: Float32Array.from(output.data), sr: config.audio.sample_rate };
}

async function speak({ id, sentences, voice, speed }) {
  if (isPiper(voice)) {
    const chunks = [];
    let sr = 22050;
    for (let i = 0; i < sentences.length; i++) {
      postMessage({ type: 'step', id, done: i, count: sentences.length, loading: !piper });
      const out = await piperSay(sentences[i], piperSpeaker(voice), speed);
      chunks.push(out.audio); sr = out.sr;
    }
    return postMessage({ type: 'audio', id, chunks, sr }, chunks.map((c) => c.buffer));
  }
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
