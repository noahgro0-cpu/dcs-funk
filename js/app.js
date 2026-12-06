import { toSpoken, splitSentences, fileNameFor } from './spoken.js';
import { renderRadio, joinChunks, PRESETS, SR_OUT } from './radio.js';
import { encode, FORMATS } from './audio-io.js';
import * as encoders from '../vendor/wasm-media-encoders.mjs';

// Grades from the Kokoro model card (A best … F worst).
// Piper voices are LibriTTS-R speakers (CC BY 4.0) from one multi-speaker model; the model
// (~80 MB) loads on first use. Speaker 182 came closest to the DCS pilot voice in a comparison
// of all 904 speakers against the game recordings.
const VOICES = [
  { id: 'piper:182', name: 'Piper 182', note: 'Amerikanisch · Piper', m: 1, rec: 'ähnlich wie im Spiel' },
  { id: 'am_michael', name: 'Michael', acc: 'US', g: 'C+', m: 1 },
  { id: 'am_fenrir', name: 'Fenrir', acc: 'US', g: 'C+', m: 1 },
  { id: 'am_puck', name: 'Puck', acc: 'US', g: 'C+', m: 1 },
  { id: 'bm_george', name: 'George', acc: 'UK', g: 'C', m: 1 },
  { id: 'bm_fable', name: 'Fable', acc: 'UK', g: 'C', m: 1 },
  { id: 'bm_lewis', name: 'Lewis', acc: 'UK', g: 'D+', m: 1 },
  { id: 'am_echo', name: 'Echo', acc: 'US', g: 'D', m: 1 },
  { id: 'am_eric', name: 'Eric', acc: 'US', g: 'D', m: 1 },
  { id: 'am_liam', name: 'Liam', acc: 'US', g: 'D', m: 1 },
  { id: 'am_onyx', name: 'Onyx', acc: 'US', g: 'D', m: 1 },
  { id: 'bm_daniel', name: 'Daniel', acc: 'UK', g: 'D', m: 1 },
  { id: 'am_adam', name: 'Adam', acc: 'US', g: 'F+', m: 1 },
  { id: 'af_heart', name: 'Heart', acc: 'US', g: 'A', m: 0 },
  { id: 'af_bella', name: 'Bella', acc: 'US', g: 'A-', m: 0 },
  { id: 'af_nicole', name: 'Nicole', acc: 'US', g: 'B-', m: 0 },
  { id: 'bf_emma', name: 'Emma', acc: 'UK', g: 'B-', m: 0 },
  { id: 'af_sarah', name: 'Sarah', acc: 'US', g: 'C+', m: 0 },
  { id: 'af_kore', name: 'Kore', acc: 'US', g: 'C+', m: 0 },
  { id: 'af_aoede', name: 'Aoede', acc: 'US', g: 'C+', m: 0 },
  { id: 'bf_isabella', name: 'Isabella', acc: 'UK', g: 'C', m: 0 },
];
const GOOD = new Set(['A', 'A-', 'B-', 'C+']);

const CHIPS = [
  'Viper 1-2, tally two bandits, nose 15 miles, hot.', 'Fox 2!', 'Fox 3!', 'Splash one.', 'Engaged, defending!',
  'Break right, break right!', 'Two, spike 270.', 'Bingo fuel, RTB.', 'Joker fuel.', 'Winchester.', 'Magnum!',
  'Contact, bullseye 090/25, angels 20.', 'Two, visual, on your left.', 'Copy, pushing.', 'Lead, two is RTB.',
];

const $ = (id) => document.getElementById(id);
const el = {};
for (const id of ['status', 'lamp', 'statusText', 'loadBar', 'loadFill', 'text', 'count', 'spokenWrap', 'spoken', 'chips',
  'voiceTabs', 'voices', 'speed', 'speedOut', 'preview', 'presets', 'presetHint', 'mask', 'squelch', 'aviation', 'cockpit',
  'cockpitOut', 'formats', 'formatHint', 'tx', 'txLabel', 'txSub', 'error', 'wave', 'emptyOut', 'outRow', 'play', 'fname',
  'save', 'meta', 'hist', 'histEmpty', 'cpuOnly', 'deviceInfo']) el[id] = $(id);

// Settings survive restarts; storage may be unavailable, so every access is guarded.
const DEFAULTS = { voice: 'am_michael', male: true, speed: 1.1, preset: 'standard', mask: true, squelch: true,
  aviation: true, cockpit: 0.3, format: 'ogg', cpuOnly: false, text: '' };
let S = { ...DEFAULTS };
try { S = { ...DEFAULTS, ...JSON.parse(localStorage.getItem('funk-settings') || '{}') }; } catch { /* first start */ }
if (!VOICES.some((v) => v.id === S.voice)) S.voice = DEFAULTS.voice;
if (!PRESETS[S.preset]) S.preset = DEFAULTS.preset;
if (!FORMATS[S.format]) S.format = DEFAULTS.format;
const save = () => { try { localStorage.setItem('funk-settings', JSON.stringify(S)); } catch { /* ignore */ } };

const fmtNum = (n, d = 1) => n.toLocaleString('de-CH', { minimumFractionDigits: d, maximumFractionDigits: d });
const fmtMB = (b) => fmtNum(b / 1048576, 0) + ' MB';

/* ---------- UI rendering ---------- */
function segment(container, items, current, onPick) {
  container.innerHTML = '';
  for (const [key, label] of items) {
    const b = document.createElement('button');
    b.type = 'button'; b.setAttribute('role', 'radio'); b.textContent = label; b.dataset.key = key;
    b.setAttribute('aria-checked', String(key === current));
    b.addEventListener('click', () => onPick(key));
    container.append(b);
  }
}

function renderVoices() {
  segment(el.voiceTabs, [['m', 'Männlich'], ['f', 'Weiblich']], S.male ? 'm' : 'f', (k) => { S.male = k === 'm'; save(); renderVoices(); });
  el.voices.innerHTML = '';
  for (const v of VOICES.filter((x) => !!x.m === S.male)) {
    const b = document.createElement('button');
    b.type = 'button'; b.setAttribute('role', 'radio'); b.className = 'voice';
    b.setAttribute('aria-checked', String(v.id === S.voice));
    const name = document.createElement('b'); name.textContent = v.name;
    const info = document.createElement('span');
    info.textContent = v.note || `${v.acc === 'UK' ? 'Britisch' : 'Amerikanisch'} · ${v.g}`;
    info.title = v.note ? 'Stimme aus dem Piper-Modell LibriTTS-R (CC BY 4.0), wird beim ersten Gebrauch geladen (rund 80 MB)' : 'Qualitätsnote laut Modellkarte (A beste … F schlechteste)';
    if (v.rec || GOOD.has(v.g)) { const r = document.createElement('span'); r.className = 'rec'; r.textContent = v.rec || 'empfohlen'; info.append(r); }
    b.append(name, info);
    b.addEventListener('click', () => { S.voice = v.id; save(); renderVoices(); });
    el.voices.append(b);
  }
}

function renderRadioSettings() {
  segment(el.presets, Object.entries(PRESETS).map(([k, p]) => [k, p.label]), S.preset, (k) => { S.preset = k; save(); renderRadioSettings(); });
  el.presetHint.textContent = PRESETS[S.preset].hint;
  // The DCS curve is used as measured; these effects are not applied with it.
  const fixed = !!PRESETS[S.preset].profile;
  for (const k of ['mask', 'squelch', 'cockpit']) { el[k].disabled = fixed; el[k].closest('label, .row').classList.toggle('off', fixed); }
  segment(el.formats, Object.entries(FORMATS).map(([k, f]) => [k, f.label]), S.format, (k) => {
    S.format = k; save(); renderRadioSettings();
    if (current) el.fname.value = el.fname.value.replace(/\.[a-z0-9]+$/i, '') + '.' + k;
  });
  el.formatHint.textContent = FORMATS[S.format].hint;
}

function renderSpoken() {
  const t = el.text.value;
  el.count.textContent = `${t.length} / 1500`;
  const spoken = toSpoken(t, { aviation: S.aviation });
  const norm = t.replace(/\s+/g, ' ').trim();
  el.spoken.textContent = spoken;
  el.spokenWrap.hidden = !spoken || spoken === norm;
}

function initControls() {
  el.text.value = S.text;
  el.speed.value = S.speed; el.cockpit.value = S.cockpit;
  el.mask.checked = S.mask; el.squelch.checked = S.squelch; el.aviation.checked = S.aviation; el.cpuOnly.checked = S.cpuOnly;
  const showRanges = () => {
    el.speedOut.textContent = fmtNum(+el.speed.value, 2) + '×';
    el.cockpitOut.textContent = Math.round(el.cockpit.value * 100) + ' %';
  };
  showRanges();
  el.speed.addEventListener('input', () => { S.speed = +el.speed.value; showRanges(); save(); });
  el.cockpit.addEventListener('input', () => { S.cockpit = +el.cockpit.value; showRanges(); save(); });
  for (const k of ['mask', 'squelch', 'aviation']) el[k].addEventListener('change', () => { S[k] = el[k].checked; save(); renderSpoken(); });
  el.cpuOnly.addEventListener('change', () => { S.cpuOnly = el.cpuOnly.checked; save(); el.deviceInfo.textContent = 'Wird beim nächsten Start der App wirksam.'; });
  el.text.addEventListener('input', () => { S.text = el.text.value; save(); renderSpoken(); });
  el.text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); transmit(); } });

  for (const c of CHIPS) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = c;
    b.addEventListener('click', () => {
      const t = el.text, s = t.selectionStart ?? t.value.length, e = t.selectionEnd ?? s;
      const before = t.value.slice(0, s), sep = before && !/\s$/.test(before) ? ' ' : '';
      t.value = before + sep + c + t.value.slice(e);
      const pos = (before + sep + c).length;
      t.focus(); t.setSelectionRange(pos, pos);
      t.dispatchEvent(new Event('input'));
    });
    el.chips.append(b);
  }
  renderVoices(); renderRadioSettings(); renderSpoken();
}

/* ---------- Speech engine (worker) ---------- */
const worker = new Worker(new URL('./tts-worker.js', import.meta.url), { type: 'module' });
let ready = false, busy = false, jobId = 0, readyText = '';
const pending = new Map();

function setStatus(text, state) {
  el.statusText.textContent = text;
  el.lamp.className = 'lamp' + (state ? ' ' + state : '');
}

worker.onmessage = ({ data: m }) => {
  if (m.type === 'progress') {
    el.loadBar.hidden = false;
    el.loadFill.style.width = `${Math.min(100, (m.loaded / m.total) * 100)}%`;
    setStatus(`Lade Sprachmodell ${fmtMB(m.loaded)} / ${fmtMB(m.total)}`);
  } else if (m.type === 'ready') {
    ready = true; el.loadBar.hidden = true;
    const dev = m.device === 'webgpu' ? 'Grafikkarte' : 'Prozessor';
    readyText = `Bereit · ${dev}`;
    setStatus(readyText, 'ok');
    el.deviceInfo.textContent = `Aktuell rechnet die Sprachausgabe mit: ${dev}.`;
    updateTx();
  } else if (m.type === 'piper-ready') {
    el.loadBar.hidden = true;
    if (ready) setStatus(readyText, 'ok');
  } else if (m.type === 'log') {
    el.deviceInfo.textContent = m.message;
  } else if (m.type === 'step') {
    pending.get(m.id)?.step(m);
  } else if (m.type === 'audio') {
    pending.get(m.id)?.resolve(m); pending.delete(m.id);
  } else if (m.type === 'error') {
    if (m.id != null && pending.has(m.id)) { el.loadBar.hidden = true; pending.get(m.id).reject(new Error(m.message)); pending.delete(m.id); }
    else { setStatus('Sprachmodell konnte nicht laden', 'bad'); showError(`Das Sprachmodell konnte nicht geladen werden: ${m.message}. Internetverbindung prüfen und die Seite neu laden.`); }
  }
};
worker.onerror = (e) => { setStatus('Fehler im Sprachmodul', 'bad'); showError(`Fehler im Sprachmodul: ${e.message || 'unbekannt'}`); };

function speak(sentences, voice, speed, onStep) {
  const id = ++jobId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, step: onStep || (() => {}) });
    worker.postMessage({ type: 'speak', id, sentences, voice, speed });
  });
}

/* ---------- Transmit ---------- */
let current = null; // { blob, url, samples, name }
const history = [];

function showError(msg) {
  if (/Failed to fetch|NetworkError|Load failed/i.test(msg)) msg = 'Keine Internetverbindung: Diese Stimme ist noch nicht auf diesem Computer gespeichert. Einmal mit Internet starten, dann sind alle Stimmen auch offline verfügbar.';
  el.error.textContent = msg; el.error.hidden = !msg;
}

function updateTx(sub) {
  el.tx.disabled = !ready || busy;
  el.preview.disabled = !ready || busy;
  el.txSub.textContent = sub || (!ready ? 'Modell wird geladen' : 'Strg + Enter');
}

async function produce(text, { addToHistory }) {
  const sentences = splitSentences(toSpoken(text, { aviation: S.aviation }));
  if (!sentences.length) throw new Error('Bitte zuerst einen englischen Funkspruch eingeben.');
  const voice = S.voice, format = S.format, opts = { preset: S.preset, mask: S.mask, squelch: S.squelch, cockpit: S.cockpit };
  const res = await speak(sentences, voice, S.speed, (m) => updateTx(m.loading ? 'Lade Piper-Stimme (einmalig, rund 80 MB) …'
    : m.count > 1 ? `Spreche Satz ${m.done + 1} von ${m.count} …` : 'Spreche …'));
  updateTx('Funkeffekt …');
  await new Promise((r) => setTimeout(r)); // let the label paint before the DSP blocks
  const samples = renderRadio(joinChunks(res.chunks, res.sr), res.sr, { ...opts, seed: (Math.random() * 2 ** 32) >>> 0 });
  updateTx('Kodiere Datei …');
  const bytes = await encode(format, samples, SR_OUT, encoders);
  const blob = new Blob([bytes], { type: FORMATS[format].mime });
  const clip = { blob, url: URL.createObjectURL(blob), samples, text, voice, preset: opts.preset,
    format, name: fileNameFor(text, voice, format) };
  if (addToHistory) addHistory(clip);
  return clip;
}

async function transmit() {
  if (busy || !ready) return;
  showError('');
  busy = true; updateTx('Spreche …');
  try {
    const clip = await produce(el.text.value, { addToHistory: true });
    showClip(clip);
    play(clip);
  } catch (e) {
    showError(e.message);
  } finally {
    busy = false; updateTx();
  }
}

el.tx.addEventListener('click', transmit);
el.preview.addEventListener('click', async () => {
  if (busy || !ready) return;
  showError(''); busy = true; updateTx('Stimmprobe …');
  try {
    const clip = await produce('Viper 1-1, radio check, how copy?', { addToHistory: false });
    play(clip);
    setTimeout(() => URL.revokeObjectURL(clip.url), 60000);
  } catch (e) { showError(e.message); } finally { busy = false; updateTx(); }
});

/* ---------- Output, playback, saving ---------- */
const audio = new Audio();
let playing = null, raf = 0;

function play(clip) {
  audio.pause();
  audio.src = clip.url; playing = clip;
  audio.play().catch(() => { /* autoplay refused: the play button still works */ });
}
audio.addEventListener('play', () => { el.play.textContent = '■'; el.play.setAttribute('aria-label', 'Stopp'); tick(); });
audio.addEventListener('pause', () => { el.play.textContent = '▶'; el.play.setAttribute('aria-label', 'Abspielen'); cancelAnimationFrame(raf); drawWave(); });
el.play.addEventListener('click', () => {
  if (!current) return;
  if (!audio.paused && playing === current) { audio.pause(); audio.currentTime = 0; } else play(current);
});
function tick() { drawWave(); raf = requestAnimationFrame(tick); }

function showClip(clip) {
  current = clip;
  el.emptyOut.hidden = true; el.outRow.hidden = false;
  el.fname.value = clip.name;
  const p = PRESETS[clip.preset].label, v = VOICES.find((x) => x.id === clip.voice)?.name;
  el.meta.textContent = `${fmtNum(clip.samples.length / SR_OUT)} s · ${FORMATS[clip.format].label} · ${fmtNum(clip.blob.size / 1024, 0)} KB · ${v} · ${p}`;
  drawWave();
}

function drawWave() {
  const c = el.wave, r = c.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  const W = Math.max(1, Math.round(r.width * dpr)), H = Math.max(1, Math.round(r.height * dpr));
  if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
  const g = c.getContext('2d');
  g.clearRect(0, 0, W, H);
  g.strokeStyle = '#123a20'; g.lineWidth = 1;
  for (let i = 1; i < 8; i++) { const x = (W * i) / 8; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
  for (let i = 1; i < 4; i++) { const y = (H * i) / 4; g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
  if (!current) return;
  const s = current.samples, step = s.length / W, mid = H / 2;
  const prog = playing === current && !audio.paused && audio.duration ? audio.currentTime / audio.duration : -1;
  for (let x = 0; x < W; x++) {
    let lo = 0, hi = 0;
    for (let i = Math.floor(x * step), e = Math.floor((x + 1) * step); i < e; i++) { const v = s[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
    g.fillStyle = prog >= 0 && x / W <= prog ? '#d9ffe3' : '#7dffa0';
    g.fillRect(x, mid - hi * mid * 0.92, 1, Math.max(1, (hi - lo) * mid * 0.92));
  }
  if (prog >= 0) { g.fillStyle = '#f2c230'; g.fillRect(Math.round(prog * W), 0, Math.max(1, dpr), H); }
}
new ResizeObserver(() => drawWave()).observe(el.wave);

function cleanName(name, ext) {
  let n = String(name || '').trim().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/\.[a-z0-9]+$/i, '');
  n = n.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'funkspruch';
  return `${n}.${ext}`;
}

async function saveClip(clip, name) {
  const fileName = cleanName(name, clip.format);
  if ('showSaveFilePicker' in window) {
    try {
      const h = await window.showSaveFilePicker({ suggestedName: fileName, id: 'dcs-funk',
        types: [{ description: `${FORMATS[clip.format].label}-Audio`, accept: { [FORMATS[clip.format].mime]: ['.' + clip.format] } }] });
      const w = await h.createWritable(); await w.write(clip.blob); await w.close();
      return;
    } catch (e) { if (e.name === 'AbortError') return; /* otherwise fall back to a normal download */ }
  }
  const a = document.createElement('a');
  a.href = clip.url; a.download = fileName; document.body.append(a); a.click(); a.remove();
}
el.save.addEventListener('click', () => current && saveClip(current, el.fname.value).catch((e) => showError(`Speichern fehlgeschlagen: ${e.message}`)));

function addHistory(clip) {
  history.unshift(clip);
  while (history.length > 20) URL.revokeObjectURL(history.pop().url);
  renderHistory();
}

function renderHistory() {
  el.hist.innerHTML = '';
  el.histEmpty.hidden = history.length > 0;
  for (const clip of history) {
    const li = document.createElement('li');
    const p = document.createElement('button'); p.type = 'button'; p.className = 'round'; p.textContent = '▶'; p.setAttribute('aria-label', 'Abspielen');
    p.addEventListener('click', () => { showClip(clip); play(clip); });
    const t = document.createElement('div');
    const tt = document.createElement('span'); tt.className = 't'; tt.textContent = clip.text; tt.title = clip.text; tt.style.display = 'block';
    const m = document.createElement('span'); m.className = 'm';
    m.textContent = `${VOICES.find((x) => x.id === clip.voice)?.name} · ${PRESETS[clip.preset].label} · ${fmtNum(clip.samples.length / SR_OUT)} s · ${FORMATS[clip.format].label}`;
    t.append(tt, m);
    const d = document.createElement('button'); d.type = 'button'; d.className = 'dl'; d.textContent = 'Speichern';
    d.addEventListener('click', () => saveClip(clip, clip.name).catch((e) => showError(`Speichern fehlgeschlagen: ${e.message}`)));
    li.append(p, t, d);
    el.hist.append(li);
  }
}

/* ---------- Start ---------- */
initControls();
renderHistory();
drawWave();
updateTx();
setStatus('Lade Sprachmodell …');
worker.postMessage({ type: 'load', backend: S.cpuOnly ? 'wasm' : 'auto', voices: VOICES.filter((v) => !v.note).map((v) => v.id) });
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
