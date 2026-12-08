import { toSpoken, splitSentences, fileNameFor } from './spoken.js';
import { renderRadio, joinChunks, PRESETS, SR_OUT, resample } from './radio.js';
import { encode, FORMATS } from './audio-io.js';
import { isPiper } from './piper.js';
import { parseRow, roundPause, formatPause, pauseToken, applyPronunciation, joinParts, assemble, PAUSE_STEP, PAUSE_MAX, findVars, fillVars } from './script.js';
import { cleanClipIds, indexPlayerFiles, resolveClip, clipLabel, joinOriginalClips, originalLibrary, MAX_CLIPS } from './originals.js';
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
const voiceById = (id) => VOICES.find((v) => v.id === id);
// Distinct colours so rows with different speakers are easy to tell apart.
const ROW_COLOURS = ['#7dffa0', '#f2c230', '#6ec9ff', '#ff9ad5', '#c7a6ff', '#ffb36b'];

const CHIPS = [
  'Viper 1-2, tally two bandits, nose 15 miles, hot.', 'Fox 2!', 'Fox 3!', 'Splash one.', 'Engaged, defending!',
  'Break right, break right!', 'Two, spike 270.', 'Bingo fuel, RTB.', 'Joker fuel.', 'Winchester.', 'Magnum!',
  'Contact, bullseye 090/25, angels 20.', 'Two, visual, on your left.', 'Copy, pushing.', 'Lead, two is RTB.',
];
const MAX_ROW = 600;

const $ = (id) => document.getElementById(id);
const el = {};
for (const id of ['status', 'lamp', 'statusText', 'loadBar', 'loadFill', 'rows', 'addRow', 'addAudio', 'audioFile',
  'scriptSel', 'scriptSave', 'scriptDel', 'spokenWrap', 'spoken', 'chips',
  'voiceTabs', 'voices', 'speed', 'speedOut', 'preview', 'presets', 'presetHint', 'mask', 'squelch', 'aviation', 'cockpit',
  'cockpitOut', 'formats', 'formatHint', 'tx', 'txLabel', 'txSub', 'error', 'wave', 'emptyOut', 'outRow', 'play', 'fname',
  'save', 'meta', 'hist', 'histEmpty', 'cpuOnly', 'deviceInfo', 'pron', 'pronAdd', 'dataExport', 'dataImport', 'dataFile',
  'dataInfo', 'vars', 'undo', 'originalImport', 'originalFiles', 'originalInfo', 'originalPicker', 'originalGroup',
  'originalQuery', 'originalAddRow', 'originalChips', 'originalCount']) el[id] = $(id);

/* ---------- Storage ---------- */
// localStorage may be missing or full; a failure is reported once instead of silently losing work.
let storageWarned = false;
function store(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch {
    if (!storageWarned) { storageWarned = true; showError('Speichern im Browser nicht möglich (Speicher voll oder gesperrt). Unter «Daten sichern» eine Sicherungsdatei anlegen.'); }
    return false;
  }
}
function load(key, fallback) {
  try { const v = JSON.parse(localStorage.getItem(key) ?? 'null'); return v ?? fallback; } catch { return fallback; }
}

const uid = () => Math.random().toString(36).slice(2, 10);
const DEFAULTS = { voice: 'am_michael', male: true, speed: 1.1, preset: 'standard', mask: true, squelch: true,
  aviation: true, cockpit: 0.3, format: 'ogg', cpuOnly: false, rows: null, active: 0, script: '', vars: {} };
let S = { ...DEFAULTS, ...load('funk-settings', {}) };
if (!voiceById(S.voice)) S.voice = DEFAULTS.voice;
if (!PRESETS[S.preset]) S.preset = DEFAULTS.preset;
if (!FORMATS[S.format]) S.format = DEFAULTS.format;
function cleanRow(r) {
  const base = { id: r?.id || uid(), pause: roundPause(r?.pause ?? 0.5) };
  if (r?.kind === 'audio') return { ...base, kind: 'audio', name: String(r.name || 'Audiodatei'), start: +r.start || 0, end: +r.end || 0 };
  if (r?.kind === 'original') return { ...base, kind: 'original', clips: cleanClipIds(r.clips) };
  return { ...base, kind: 'tts', voice: voiceById(r?.voice) ? r.voice : S.voice, text: String(r?.text ?? '').slice(0, MAX_ROW),
    variant: +r?.variant || 0 };
}
// Earlier versions had a single text box: it becomes row 1.
if (!Array.isArray(S.rows) || !S.rows.length) S.rows = [cleanRow({ voice: S.voice, text: S.text || '' })];
S.rows = S.rows.map(cleanRow);
delete S.text;
S.active = Math.min(Math.max(0, S.active | 0), S.rows.length - 1);
if (!S.vars || typeof S.vars !== 'object' || Array.isArray(S.vars)) S.vars = {};
const save = () => store('funk-settings', S);

/* ---------- Undo ---------- */
// Snapshots of the script before each change; typing counts as one change per text field visit.
const undoStack = [];
let typingSnap = false;
function pushUndo() {
  undoStack.push(JSON.stringify({ rows: S.rows, vars: S.vars, active: S.active, script: S.script }));
  if (undoStack.length > 50) undoStack.shift();
  if (el.undo) el.undo.disabled = false;
}
function undo() {
  const snap = undoStack.pop();
  if (!snap) return;
  const d = JSON.parse(snap);
  S.rows = d.rows; S.vars = d.vars; S.active = Math.min(d.active, S.rows.length - 1); S.script = d.script;
  save(); renderScripts(); renderRows(); renderVoices(); renderVars(true);
  el.undo.disabled = !undoStack.length;
}

let bausteine = load('funk-bausteine', []).filter((b) => typeof b === 'string');
let drehbuecher = load('funk-drehbuecher', {});
let aussprache = load('funk-aussprache', []).filter((p) => p && typeof p.from === 'string');
const audioData = new Map(); // row id -> Float32Array at SR_OUT (imported files stay in memory only)
let originals = new Map();
const decodedOriginals = new Map();

const fmtNum = (n, d = 1) => n.toLocaleString('de-CH', { minimumFractionDigits: d, maximumFractionDigits: d });
const fmtMB = (b) => fmtNum(b / 1048576, 0) + ' MB';
const activeRow = () => S.rows[S.active];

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
  const row = activeRow();
  const current = row?.kind === 'tts' ? row.voice : null;
  segment(el.voiceTabs, [['m', 'Männlich'], ['f', 'Weiblich']], S.male ? 'm' : 'f', (k) => { S.male = k === 'm'; save(); renderVoices(); });
  el.voices.innerHTML = '';
  for (const v of VOICES.filter((x) => !!x.m === S.male)) {
    const b = document.createElement('button');
    b.type = 'button'; b.setAttribute('role', 'radio'); b.className = 'voice';
    b.setAttribute('aria-checked', String(v.id === current));
    const name = document.createElement('b'); name.textContent = v.name;
    const info = document.createElement('span');
    info.textContent = v.note || `${v.acc === 'UK' ? 'Britisch' : 'Amerikanisch'} · ${v.g}`;
    info.title = v.note ? 'Stimme aus dem Piper-Modell LibriTTS-R (CC BY 4.0), wird beim ersten Gebrauch geladen (rund 80 MB)' : 'Qualitätsnote laut Modellkarte (A beste … F schlechteste)';
    if (v.rec || GOOD.has(v.g)) { const r = document.createElement('span'); r.className = 'rec'; r.textContent = v.rec || 'empfohlen'; info.append(r); }
    b.append(name, info);
    b.addEventListener('click', () => {
      const r = activeRow();
      S.voice = v.id;
      if (r?.kind === 'tts' && r.voice !== v.id) { pushUndo(); r.voice = v.id; }
      save(); renderVoices(); renderRows();
    });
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

/* ---------- Script rows ---------- */
let lastField = null, lastSel = [0, 0]; // where a Baustein goes

function colourFor(voice) {
  const used = [...new Set(S.rows.filter((r) => r.kind === 'tts').map((r) => r.voice))];
  return ROW_COLOURS[Math.max(0, used.indexOf(voice)) % ROW_COLOURS.length];
}

function iconButton(label, title, onClick, extra = '') {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'icon ' + extra; b.textContent = label; b.title = title; b.setAttribute('aria-label', title);
  b.addEventListener('click', onClick);
  return b;
}

function setActive(i) {
  if (S.active === i) return;
  S.active = i; save();
  el.rows.querySelectorAll('.srow').forEach((li, j) => li.classList.toggle('active', j === i));
  const r = activeRow();
  if (r?.kind === 'tts' && voiceById(r.voice)) S.male = !!voiceById(r.voice).m;
  renderVoices(); renderSpoken();
}

function moveRow(i, d) {
  const j = i + d;
  if (j < 0 || j >= S.rows.length) return;
  pushUndo();
  [S.rows[i], S.rows[j]] = [S.rows[j], S.rows[i]];
  S.active = j; save(); renderRows();
  el.rows.children[j]?.querySelector(`button[data-move="${d}"]`)?.focus();
}

function removeRow(i) {
  const r = S.rows[i];
  if (r.kind === 'tts' && r.text.trim() && !confirm('Diese Zeile löschen?')) return;
  pushUndo();
  S.rows.splice(i, 1);
  audioData.delete(r.id);
  if (!S.rows.length) S.rows.push(cleanRow({ voice: S.voice }));
  S.active = Math.min(S.active, S.rows.length - 1);
  save(); renderRows(); renderVoices();
}

function pauseStepper(row) {
  const wrap = document.createElement('div'); wrap.className = 'stepper';
  const label = document.createElement('span'); label.textContent = 'Pause danach';
  const out = document.createElement('output'); out.textContent = formatPause(row.pause);
  const set = (v) => { pushUndo(); row.pause = roundPause(v); out.textContent = formatPause(row.pause); save(); };
  wrap.append(label,
    iconButton('–', `Pause danach ${fmtNum(PAUSE_STEP)} s kürzer`, () => set(row.pause - PAUSE_STEP)), out,
    iconButton('+', `Pause danach ${fmtNum(PAUSE_STEP)} s länger`, () => set(Math.min(PAUSE_MAX, row.pause + PAUSE_STEP))));
  return wrap;
}

function renderRows() {
  el.rows.innerHTML = '';
  S.rows.forEach((row, i) => {
    const li = document.createElement('li');
    li.className = 'srow' + (i === S.active ? ' active' : '');
    li.addEventListener('focusin', () => setActive(i));
    li.addEventListener('pointerdown', () => setActive(i));
    const head = document.createElement('div'); head.className = 'srow-head';
    const num = document.createElement('span'); num.className = 'num'; num.textContent = String(i + 1);
    head.append(num);

    if (row.kind === 'tts') {
      li.style.setProperty('--rc', colourFor(row.voice));
      const sel = document.createElement('select');
      sel.setAttribute('aria-label', `Stimme für Zeile ${i + 1}`);
      for (const v of VOICES) { const o = document.createElement('option'); o.value = v.id; o.textContent = `${v.name}${v.m ? '' : ' (w)'}`; sel.append(o); }
      sel.value = row.voice;
      sel.addEventListener('change', () => { pushUndo(); row.voice = sel.value; S.voice = sel.value; S.male = !!voiceById(sel.value).m; save(); renderRows(); renderVoices(); });
      head.append(sel);
    } else {
      li.style.setProperty('--rc', '#a3adb0');
      const t = document.createElement('span'); t.className = 'fileName';
      t.textContent = row.kind === 'original' ? 'Dodge · Original' : `🎵 ${row.name}`;
      head.append(t);
    }
    const tools = document.createElement('span'); tools.className = 'tools';
    tools.append(iconButton('▶', `Zeile ${i + 1} probehören`, () => previewRow(i)));
    if (row.kind === 'tts' && isPiper(row.voice)) {
      tools.append(iconButton('↻', 'Neue Variante sprechen (Piper betont jedes Mal etwas anders)', () => { row.variant++; save(); previewRow(i); }));
    }
    tools.append(iconButton('⬇', `Nur Zeile ${i + 1} als Datei speichern`, () => exportRow(i)));
    if (row.kind === 'tts') tools.append(iconButton('☆', 'Als Schnellbaustein speichern', () => addBaustein(row.text)));
    const up = iconButton('↑', 'Nach oben', () => moveRow(i, -1)); up.dataset.move = '-1'; up.disabled = i === 0;
    const down = iconButton('↓', 'Nach unten', () => moveRow(i, 1)); down.dataset.move = '1'; down.disabled = i === S.rows.length - 1;
    tools.append(up, down, iconButton('✕', `Zeile ${i + 1} löschen`, () => removeRow(i), 'del'));
    head.append(tools);
    li.append(head);

    if (row.kind === 'tts') {
      const box = document.createElement('div'); box.className = 'mfd';
      const ta = document.createElement('textarea');
      ta.rows = 2; ta.maxLength = MAX_ROW; ta.spellcheck = false; ta.autocomplete = 'off'; ta.value = row.text;
      ta.setAttribute('aria-label', `Text Zeile ${i + 1}`);
      ta.placeholder = i === 0 ? 'Nalchik tower, Dodge 5, request takeoff.' : 'Nächster Funkspruch …';
      const count = document.createElement('span');
      const remember = () => { lastField = ta; lastSel = [ta.selectionStart, ta.selectionEnd]; };
      ta.addEventListener('focus', () => { typingSnap = false; });
      ta.addEventListener('input', () => { if (!typingSnap) { pushUndo(); typingSnap = true; } row.text = ta.value; count.textContent = `${ta.value.length} / ${MAX_ROW}`; save(); renderSpoken(); renderVars(); updateTx(); remember(); });
      for (const ev of ['keyup', 'click', 'select', 'focus']) ta.addEventListener(ev, remember);
      ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); transmit(); } });
      const foot = document.createElement('div'); foot.className = 'mfd-foot';
      count.textContent = `${row.text.length} / ${MAX_ROW}`;
      const pb = document.createElement('button'); pb.type = 'button'; pb.className = 'small'; pb.textContent = '⏸ Pause';
      pb.title = 'Pause an der Cursor-Stelle einfügen (Länge im Text änderbar)';
      pb.addEventListener('click', () => insertAt(ta, ` ${pauseToken(1)} `));
      foot.append(pb, count);
      box.append(ta, foot);
      li.append(box);
    } else if (row.kind === 'audio') {
      li.append(audioControls(row));
    } else {
      li.append(originalControls(row));
    }
    li.append(pauseStepper(row));
    el.rows.append(li);
  });
  renderSpoken();
  updateTx();
}

function audioControls(row) {
  const wrap = document.createElement('div'); wrap.className = 'audio-ctl';
  const data = audioData.get(row.id);
  if (!data) {
    const p = document.createElement('p'); p.className = 'hint';
    p.textContent = 'Die Audiodatei ist nach dem Neuladen nicht mehr im Speicher.';
    wrap.append(p, Object.assign(document.createElement('button'), {
      type: 'button', className: 'small', textContent: 'Datei neu wählen', onclick: () => pickAudio(row),
    }));
    return wrap;
  }
  const dur = data.length / SR_OUT;
  if (!row.end || row.end > dur) row.end = +dur.toFixed(1);
  const num = (label, key) => {
    const l = document.createElement('label'); l.className = 'num-in';
    const span = document.createElement('span'); span.textContent = label;
    const inp = document.createElement('input'); inp.type = 'number'; inp.min = 0; inp.max = dur.toFixed(1); inp.step = 0.1; inp.value = row[key];
    inp.addEventListener('change', () => {
      let v = Math.min(dur, Math.max(0, +inp.value || 0));
      if (key === 'start') v = Math.min(v, row.end - 0.1); else v = Math.max(v, row.start + 0.1);
      row[key] = +v.toFixed(1); inp.value = row[key]; save();
    });
    l.append(span, inp, document.createTextNode(' s'));
    return l;
  };
  const info = document.createElement('span'); info.className = 'hint'; info.textContent = `Länge ${fmtNum(dur)} s · wird ohne Funkeffekt übernommen`;
  wrap.append(num('Anfang', 'start'), num('Ende', 'end'), info);
  return wrap;
}

function insertAt(ta, text, sel = [ta.selectionStart ?? ta.value.length, ta.selectionEnd ?? ta.value.length]) {
  pushUndo(); typingSnap = true;
  const [s, e] = sel;
  const before = ta.value.slice(0, s), sep = before && !/\s$/.test(before) && !/^\s/.test(text) ? ' ' : '';
  ta.value = (before + sep + text + ta.value.slice(e)).slice(0, MAX_ROW);
  const pos = Math.min(ta.value.length, (before + sep + text).length);
  ta.focus(); ta.setSelectionRange(pos, pos);
  ta.dispatchEvent(new Event('input'));
}

function addRow(row) {
  pushUndo();
  S.rows.splice(S.active + 1, 0, row);
  S.active += 1; save(); renderRows(); renderVoices();
  el.rows.children[S.active]?.querySelector('textarea, button')?.focus();
}

function renderSpoken() {
  const r = activeRow();
  if (!r || r.kind !== 'tts') { el.spokenWrap.hidden = true; return; }
  const { lead, parts, tail } = parseRow(fillVars(r.text, S.vars));
  const pause = (s) => (s ? ` ⏸${formatPause(s)} ` : '');
  const spoken = pause(lead) + parts.map((p) => toSpoken(applyPronunciation(p.text, aussprache), { aviation: S.aviation }) + pause(p.pauseAfter)).join('') + pause(tail);
  el.spoken.textContent = spoken.trim();
  el.spokenWrap.hidden = !spoken.trim() || spoken.trim() === r.text.replace(/\s+/g, ' ').trim();
}

/* ---------- Bausteine ---------- */
function renderChips() {
  el.chips.innerHTML = '';
  const add = (text, own) => {
    const wrap = document.createElement('span'); wrap.className = 'chip' + (own ? ' own' : '');
    const b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.title = 'In die markierte Zeile einfügen';
    b.addEventListener('mousedown', (e) => e.preventDefault()); // keep the cursor in the text field
    b.addEventListener('click', () => insertBaustein(text));
    wrap.append(b);
    if (own) wrap.append(iconButton('✕', `Baustein «${text}» löschen`, () => { bausteine = bausteine.filter((x) => x !== text); store('funk-bausteine', bausteine); renderChips(); }, 'del'));
    el.chips.append(wrap);
  };
  bausteine.forEach((t) => add(t, true));
  CHIPS.filter((c) => !bausteine.includes(c)).forEach((t) => add(t, false));
}

function insertBaustein(text) {
  let r = activeRow();
  if (r?.kind !== 'tts') { addRow(cleanRow({ voice: S.voice })); r = activeRow(); }
  const ta = el.rows.children[S.active]?.querySelector('textarea');
  if (!ta) return;
  insertAt(ta, text, lastField === ta ? lastSel : [ta.value.length, ta.value.length]);
}

function addBaustein(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return showError('Die Zeile ist leer – nichts zu speichern.');
  if (!bausteine.includes(t)) { bausteine.unshift(t); store('funk-bausteine', bausteine); }
  showError(''); renderChips();
  el.chips.querySelector('.chip.own button')?.focus();
}

/* ---------- Drehbücher ---------- */
const storableRows = () => S.rows.map((r) => {
  if (r.kind === 'audio') return { kind: 'audio', name: r.name, start: r.start, end: r.end, pause: r.pause };
  return r.kind === 'original' ? { ...r, clips: [...r.clips] } : { ...r };
});

function renderScripts() {
  el.scriptSel.innerHTML = '';
  const blank = document.createElement('option'); blank.value = ''; blank.textContent = '– neues Drehbuch –'; el.scriptSel.append(blank);
  for (const name of Object.keys(drehbuecher).sort((a, b) => a.localeCompare(b, 'de'))) {
    const o = document.createElement('option'); o.value = name; o.textContent = name; el.scriptSel.append(o);
  }
  el.scriptSel.value = drehbuecher[S.script] ? S.script : '';
  el.scriptDel.disabled = !drehbuecher[S.script];
}

el.scriptSel.addEventListener('change', () => {
  const name = el.scriptSel.value;
  pushUndo();
  if (!name) { S.script = ''; S.rows = [cleanRow({ voice: S.voice })]; S.active = 0; }
  else {
    const d = drehbuecher[name], rows = Array.isArray(d) ? d : d?.rows || [];
    S.script = name; S.rows = rows.map(cleanRow); if (!S.rows.length) S.rows = [cleanRow({})]; S.active = 0;
    S.vars = { ...(Array.isArray(d) ? {} : d?.vars || {}) };
  }
  save(); renderScripts(); renderRows(); renderVoices(); renderVars(true);
});
el.scriptSave.addEventListener('click', () => {
  const name = (prompt('Name des Drehbuchs:', S.script || '') || '').trim().slice(0, 60);
  if (!name) return;
  if (drehbuecher[name] && name !== S.script && !confirm(`«${name}» gibt es schon. Überschreiben?`)) return;
  drehbuecher[name] = { rows: storableRows(), vars: { ...S.vars } }; S.script = name;
  if (store('funk-drehbuecher', drehbuecher)) save();
  renderScripts();
});
el.scriptDel.addEventListener('click', () => {
  if (!drehbuecher[S.script] || !confirm(`Drehbuch «${S.script}» löschen? Die Zeilen bleiben im Editor.`)) return;
  delete drehbuecher[S.script]; S.script = '';
  store('funk-drehbuecher', drehbuecher); save(); renderScripts();
});

/* ---------- Aussprache ---------- */
function renderPron() {
  el.pron.innerHTML = '';
  aussprache.forEach((p, i) => {
    const row = document.createElement('div'); row.className = 'pron-row';
    const mk = (key, ph, label) => {
      const inp = document.createElement('input'); inp.value = p[key]; inp.placeholder = ph; inp.setAttribute('aria-label', label); inp.spellcheck = false;
      inp.addEventListener('input', () => { p[key] = inp.value; store('funk-aussprache', aussprache); renderSpoken(); });
      return inp;
    };
    const arrow = document.createElement('span'); arrow.textContent = '→';
    row.append(mk('from', 'Mozdok', 'Geschriebenes Wort'), arrow, mk('to', 'Moz dock', 'So soll es klingen'),
      iconButton('✕', 'Eintrag löschen', () => { aussprache.splice(i, 1); store('funk-aussprache', aussprache); renderPron(); renderSpoken(); }, 'del'));
    el.pron.append(row);
  });
}
el.pronAdd.addEventListener('click', () => { aussprache.push({ from: '', to: '' }); renderPron(); el.pron.querySelector('.pron-row:last-child input')?.focus(); });

/* ---------- Backup file ---------- */
el.dataExport.addEventListener('click', () => {
  const data = { app: 'funkspruch-studio', version: 1, bausteine, drehbuecher, aussprache };
  const blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'funkspruch-studio-daten.json';
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  el.dataInfo.textContent = `Gesichert: ${bausteine.length} Bausteine, ${Object.keys(drehbuecher).length} Drehbücher, ${aussprache.length} Aussprache-Einträge.`;
});
el.dataImport.addEventListener('click', () => el.dataFile.click());
el.dataFile.addEventListener('change', async () => {
  const f = el.dataFile.files[0]; el.dataFile.value = '';
  if (!f) return;
  try {
    if (f.size > 5e6) throw new Error('Datei zu gross');
    const d = JSON.parse(await f.text());
    if (d?.app !== 'funkspruch-studio') throw new Error('keine Sicherungsdatei des Funkspruch-Studios');
    const nb = (Array.isArray(d.bausteine) ? d.bausteine : []).filter((b) => typeof b === 'string' && b.trim()).map((b) => b.slice(0, MAX_ROW));
    bausteine = [...new Set([...bausteine, ...nb])];
    for (const [name, v] of Object.entries(d.drehbuecher || {})) {
      const rows = Array.isArray(v) ? v : v?.rows;
      if (!Array.isArray(rows)) continue;
      const vars = Object.fromEntries(Object.entries(Array.isArray(v) ? {} : v?.vars || {}).map(([k, x]) => [String(k).slice(0, 30), String(x).slice(0, 60)]));
      drehbuecher[String(name).slice(0, 60)] = { rows: rows.map(cleanRow).map((r) => (r.kind === 'audio' ? { ...r, id: undefined } : r)), vars };
    }
    for (const p of Array.isArray(d.aussprache) ? d.aussprache : []) {
      if (typeof p?.from !== 'string' || typeof p?.to !== 'string') continue;
      const hit = aussprache.find((x) => x.from.toLowerCase() === p.from.toLowerCase());
      if (hit) hit.to = p.to; else aussprache.push({ from: p.from, to: p.to });
    }
    store('funk-bausteine', bausteine); store('funk-drehbuecher', drehbuecher); store('funk-aussprache', aussprache);
    renderChips(); renderScripts(); renderPron(); renderSpoken();
    el.dataInfo.textContent = `Geladen: ${nb.length} Bausteine, ${Object.keys(d.drehbuecher || {}).length} Drehbücher, ${(d.aussprache || []).length} Aussprache-Einträge.`;
  } catch (e) { el.dataInfo.textContent = `Laden fehlgeschlagen: ${e.message}`; }
});

/* ---------- Original recordings ---------- */
const ORIGINAL_FAVOURITES = [
  ['callsign/dodge.wav', 'Dodge'], ['messages/ip inbound.wav', 'IP inbound'], ['inbound.wav', 'Inbound'],
  ['messages/request taxi to runway.wav', 'Request taxi'], ['messages/request takeoff.wav', 'Request takeoff'],
  ['messages/request landing.wav', 'Request landing'], ['messages/request tasking.wav', 'Request tasking'],
  ['messages/fence in.wav', 'Fence in'], ['messages/fence out.wav', 'Fence out'],
  ['messages/break left.wav', 'Break left'], ['messages/break right.wav', 'Break right'],
  ['messages/checking-out.wav', 'Checking out'],
];
let originalSaving = false;

function originalControls(row) {
  if (!row.clips.length || !originals.size) {
    const hint = document.createElement('p'); hint.className = 'hint';
    hint.textContent = originals.size ? 'Unten auf eine Originalaufnahme klicken.' : 'Zum Abspielen den Player-Ordner wählen.';
    return hint;
  }
  const list = document.createElement('ol'); list.className = 'original-parts';
  list.setAttribute('aria-label', 'Aufnahmen in dieser Zeile');
  row.clips.forEach((id, i) => {
    const part = document.createElement('li');
    const label = clipLabel(id, originals);
    const remove = iconButton('×', `Aufnahme ${i + 1} «${label}» entfernen`, () => {
      pushUndo(); row.clips.splice(i, 1); save(); renderRows();
      const buttons = el.rows.children[S.rows.indexOf(row)]?.querySelectorAll('.original-parts button');
      (buttons?.[Math.min(i, buttons.length - 1)] ?? el.originalQuery).focus();
    }, 'del');
    part.append(label, remove); list.append(part);
  });
  return list;
}

function insertOriginal(id) {
  const row = activeRow();
  if (row.kind === 'original') {
    if (row.clips.length >= MAX_CLIPS) {
      el.originalInfo.textContent = 'Diese Zeile ist voll. Mit «+ Originalzeile» weitermachen.';
      return;
    }
    pushUndo();
    row.clips.push(id);
  } else {
    pushUndo();
    const next = cleanRow({ kind: 'original', clips: id ? [id] : [], pause: row.pause });
    if (row.kind === 'tts' && !row.text.trim()) S.rows.splice(S.active, 1, next);
    else { S.rows.splice(S.active + 1, 0, next); S.active++; }
  }
  save(); renderRows(); renderVoices(); renderVars();
  showError('');
  el.originalInfo.textContent = `${clipLabel(id, originals)} in Zeile ${S.active + 1} eingefügt.`;
}

function renderOriginalPicker() {
  el.originalChips.replaceChildren();
  const query = el.originalQuery.value.trim().toLowerCase();
  const group = el.originalGroup.value;
  const favourites = ORIGINAL_FAVOURITES.filter(([id]) => originals.has(id));
  const digits = Array.from({ length: 10 }, (_, i) => [`digit:${i}`, String(i)])
    .filter(([id]) => resolveClip([id], 0, originals));
  const paths = [...originals.keys()].filter((id) => !/^digits\/[0-9]-(begin|continue|end)\.wav$/.test(id))
    .map((id) => [id, clipLabel(id, originals)]).sort((a, b) => a[1].localeCompare(b[1], 'en', { numeric: true }));
  const options = query ? [...digits, ...paths].filter(([, label]) => label.toLowerCase().includes(query))
    : group === 'favourites' ? [...favourites, ...digits] : group === 'digits' ? digits
      : group === 'all' ? [...digits, ...paths] : paths.filter(([id]) => id.startsWith(`${group}/`));
  const visible = options.slice(0, 48);
  for (const [id, label] of visible) {
    const button = document.createElement('button'); button.type = 'button'; button.textContent = label;
    button.title = `«${label}» ins Drehbuch einsetzen${id.includes('/') ? ` (${id.split('/')[0]})` : ''}`;
    button.addEventListener('click', () => insertOriginal(id));
    el.originalChips.append(button);
  }
  el.originalCount.textContent = !options.length ? 'Keine Aufnahme gefunden.' : options.length > visible.length
    ? `${visible.length} von ${options.length} Aufnahmen. Mit der Suche eingrenzen.` : '';
}

function showOriginalLibrary(message) {
  el.originalInfo.textContent = message;
  el.originalPicker.hidden = !originals.size;
  if (originals.size) renderOriginalPicker();
  renderRows();
}

async function initOriginals() {
  el.originalInfo.textContent = 'Gespeicherte Aufnahmen werden geprüft …';
  try {
    const saved = await originalLibrary();
    if (originals.size) return;
    originals = saved;
    showOriginalLibrary(originals.size ? `${originals.size} Aufnahmen lokal verfügbar.` : 'Einmal den entpackten Player-Ordner wählen.');
  } catch {
    if (!originals.size) showOriginalLibrary('Gespeicherte Aufnahmen sind nicht verfügbar. Player-Ordner wählen.');
  }
}

el.originalImport.addEventListener('click', () => el.originalFiles.click());
el.originalFiles.addEventListener('change', async () => {
  const files = [...el.originalFiles.files];
  el.originalFiles.value = '';
  if (!files.length || busy || originalSaving) return;
  originalSaving = true; updateTx();
  try {
    const selected = indexPlayerFiles(files);
    originals = selected; decodedOriginals.clear();
    showOriginalLibrary(`${selected.size} Aufnahmen geladen. Klick fügt sie ins Drehbuch ein.`);
    try { await originalLibrary(selected); } catch {
      el.originalInfo.textContent = `${selected.size} Aufnahmen für diese Sitzung geladen.`;
    }
  } catch (error) {
    el.originalInfo.textContent = error.message;
  } finally {
    originalSaving = false; updateTx();
  }
});
el.originalQuery.addEventListener('input', renderOriginalPicker);
el.originalGroup.addEventListener('change', () => { el.originalQuery.value = ''; renderOriginalPicker(); });
el.originalAddRow.addEventListener('click', () => addRow(cleanRow({ kind: 'original' })));

/* ---------- Audio import ---------- */
async function decodeAudioFile(file) {
  const ctx = new OfflineAudioContext(1, 1, SR_OUT);
  const buf = await ctx.decodeAudioData(await file.arrayBuffer());
  const mono = new Float32Array(buf.length);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const data = buf.getChannelData(c);
    for (let i = 0; i < data.length; i++) mono[i] += data[i] / buf.numberOfChannels;
  }
  return buf.sampleRate === SR_OUT ? mono : resample(mono, buf.sampleRate, SR_OUT);
}

async function decodeOriginal(entry) {
  if (!decodedOriginals.has(entry)) decodedOriginals.set(entry, await decodeAudioFile(entry.file));
  return decodedOriginals.get(entry);
}

let pendingAudioRow = null;
function pickAudio(row) { pendingAudioRow = row; el.audioFile.click(); }
el.addAudio.addEventListener('click', () => pickAudio(null));
el.audioFile.addEventListener('change', async () => {
  const f = el.audioFile.files[0]; el.audioFile.value = '';
  if (!f) return;
  try {
    if (f.size > 100e6) throw new Error('Datei grösser als 100 MB');
    const x = await decodeAudioFile(f);
    let row = pendingAudioRow;
    if (!row) { row = cleanRow({ kind: 'audio', name: f.name, pause: 0.5 }); addRow(row); } else pushUndo();
    row.name = f.name; row.start = 0; row.end = +(x.length / SR_OUT).toFixed(1);
    audioData.set(row.id, x); save(); renderRows();
    showError('');
  } catch (e) {
    showError(`Audiodatei konnte nicht gelesen werden: ${e.message || e}. Unterstützt werden WAV, OGG und MP3.`);
  } finally { pendingAudioRow = null; }
});

/* ---------- Controls ---------- */
function initControls() {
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
  el.addRow.addEventListener('click', () => {
    const prev = activeRow();
    addRow(cleanRow({ voice: prev?.kind === 'tts' ? prev.voice : S.voice }));
  });
  renderRows(); renderVoices(); renderRadioSettings(); renderChips(); renderScripts(); renderPron(); renderVars(true);
  el.undo.disabled = true;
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
    else {
      setStatus('Sprachmodell konnte nicht laden', 'bad');
      el.deviceInfo.textContent = `Das Sprachmodell konnte nicht geladen werden: ${m.message}.`;
      if (!originals.size) showError(`Das Sprachmodell konnte nicht geladen werden: ${m.message}. Internetverbindung prüfen und die Seite neu laden.`);
    }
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

// Spoken sentences are kept, so changing one row does not re-speak the others.
const ttsCache = new Map();
async function speakCached(sentences, voice, variant, onStep) {
  // Piper 182 was chosen at its natural pace; the default 1,10× of the slider maps to that.
  const speed = isPiper(voice) ? S.speed / 1.1 : S.speed;
  const key = (s) => `${voice}|${speed}|${variant}|${s}`;
  const missing = [...new Set(sentences.filter((s) => !ttsCache.has(key(s))))];
  if (missing.length) {
    const res = await speak(missing, voice, speed, onStep);
    missing.forEach((s, i) => ttsCache.set(key(s), { audio: res.chunks[i], sr: res.sr }));
    while (ttsCache.size > 400) ttsCache.delete(ttsCache.keys().next().value);
  }
  const got = sentences.map((s) => ttsCache.get(key(s)));
  return { chunks: got.map((g) => g.audio), sr: got[0].sr };
}

/* ---------- Rendering ---------- */
let current = null; // { blob, url, samples, name, ... }
const history = [];

function showError(msg) {
  if (/Failed to fetch|NetworkError|Load failed/i.test(msg)) msg = 'Keine Internetverbindung: Diese Stimme ist noch nicht auf diesem Computer gespeichert. Einmal mit Internet starten, dann sind alle Stimmen auch offline verfügbar.';
  el.error.textContent = msg; el.error.hidden = !msg;
}

function updateTx(sub) {
  const local = S.rows.some((row) => row.kind !== 'tts' && speakable(row));
  const usingModel = needsModel(S.rows);
  el.tx.disabled = busy || (!ready && (usingModel || !local));
  el.preview.disabled = !ready || busy;
  el.originalImport.disabled = originalSaving || busy;
  el.rows.querySelectorAll('.tools button:first-child').forEach((b, i) => {
    const row = S.rows[i];
    b.disabled = busy || (row.kind === 'tts' ? !ready : !speakable(row));
  });
  el.txSub.textContent = sub || (local && !usingModel ? 'Lokale Aufnahmen' : !ready ? 'Modell wird geladen' : 'Strg + Enter');
}

function speakable(row) {
  if (row.kind === 'audio') return audioData.has(row.id);
  if (row.kind === 'original') return row.clips.length > 0 && row.clips.every((_, i) => resolveClip(row.clips, i, originals));
  return parseRow(fillVars(row.text, S.vars)).parts.length > 0;
}
const needsModel = (rows) => rows.some((row) => row.kind === 'tts' && speakable(row));

// One row -> { x, speechStart, speechEnd, lead, pauseAfter } at SR_OUT.
async function renderRow(row, { first, last, label }) {
  if (row.kind === 'original') {
    const files = row.clips.map((_, i) => resolveClip(row.clips, i, originals));
    const x = joinOriginalClips(await Promise.all(files.map(decodeOriginal)), SR_OUT);
    if (!x.length) throw new Error('Die Originalzeile enthält kein hörbares Signal.');
    return { x, speechStart: 0, speechEnd: x.length, lead: 0, pauseAfter: row.pause };
  }
  if (row.kind === 'audio') {
    const data = audioData.get(row.id);
    const x = data.slice(Math.round(row.start * SR_OUT), Math.round((row.end || data.length / SR_OUT) * SR_OUT));
    let a = 0, b = x.length - 1;
    while (a < x.length && Math.abs(x[a]) < 0.01) a++;
    while (b > a && Math.abs(x[b]) < 0.01) b--;
    return { x, speechStart: a, speechEnd: b, lead: 0, pauseAfter: row.pause };
  }
  const { lead, parts, tail } = parseRow(fillVars(row.text, S.vars));
  const voiced = [];
  let sr = 24000;
  for (const p of parts) {
    const sentences = splitSentences(toSpoken(applyPronunciation(p.text, aussprache), { aviation: S.aviation }));
    if (!sentences.length) continue;
    const res = await speakCached(sentences, row.voice, row.variant, (m) => updateTx(m.loading ? 'Lade Piper-Stimme (einmalig, rund 80 MB) …' : label));
    sr = res.sr;
    voiced.push({ audio: joinChunks(res.chunks, sr), pauseAfter: p.pauseAfter });
  }
  updateTx('Funkeffekt …');
  await new Promise((r) => setTimeout(r)); // let the label paint before the DSP blocks
  const opts = { preset: S.preset, mask: S.mask, squelch: S.squelch, cockpit: S.cockpit, seed: (Math.random() * 2 ** 32) >>> 0,
    padStartMs: first ? 500 : 0, padEndMs: last ? 500 : 0 };
  const x = renderRadio(joinParts(voiced, sr), sr, opts);
  return { x, speechStart: x.speechStart, speechEnd: x.speechEnd, lead, pauseAfter: row.pause + tail };
}

async function produce(rows, { addToHistory, name }) {
  const open = findVars(rows.filter((r) => r.kind === 'tts').map((r) => fillVars(r.text, S.vars)));
  if (open.length) throw new Error(`Bitte zuerst einen Wert für ${open.map((v) => '{' + v + '}').join(', ')} eintragen (Feld «Platzhalter» über den Zeilen).`);
  if (rows.some((r) => r.kind === 'original' && r.clips.length && !speakable(r))) {
    throw new Error('Für dieses Drehbuch fehlen Originalaufnahmen. Bitte den passenden Player-Ordner wählen.');
  }
  const list = rows.filter(speakable).map((r) => r.kind === 'original' ? { ...r, clips: [...r.clips] } : r);
  if (!list.length) throw new Error('Bitte Text eingeben oder eine Aufnahme ins Drehbuch einsetzen.');
  const rendered = [];
  for (let i = 0; i < list.length; i++) {
    const label = `Verarbeite Zeile ${i + 1} von ${list.length} …`;
    updateTx(label);
    rendered.push(await renderRow(list[i], { first: i === 0, last: i === list.length - 1, label }));
  }
  const samples = assemble(rendered, SR_OUT);
  updateTx('Kodiere Datei …');
  const format = S.format;
  const bytes = await encode(format, samples, SR_OUT, encoders);
  const blob = new Blob([bytes], { type: FORMATS[format].mime });
  const ttsRows = list.filter((r) => r.kind === 'tts');
  const voices = [...new Set(ttsRows.map((r) => r.voice))];
  const hasOriginals = list.some((r) => r.kind === 'original');
  const voiceLabel = voices.length === 1 ? voiceById(voices[0])?.name : voices.length ? `${voices.length} Stimmen` : hasOriginals ? 'Dodge · Original' : 'Audiodatei';
  const text = list.map((r) => {
    if (r.kind === 'tts') return fillVars(r.text, S.vars).replace(/\s+/g, ' ').trim();
    if (r.kind === 'original') return r.clips.map((id) => clipLabel(id, originals)).join(' ');
    return `[${r.name}]`;
  }).join(' / ');
  const firstText = fillVars(ttsRows[0]?.text || '', S.vars).replace(/\[[^\]]*\]/g, ' ') || (hasOriginals ? text : 'funkspruch');
  const fileName = name ? cleanName(name, format) : fileNameFor(firstText, voices.length === 1 ? voices[0] : '', format);
  const clip = { blob, url: URL.createObjectURL(blob), samples, text, voiceLabel, preset: ttsRows.length ? S.preset : null,
    originalOnly: list.every((row) => row.kind === 'original'), format, name: fileName };
  if (addToHistory) addHistory(clip);
  return clip;
}

async function run(rows, job) {
  if (busy || (!ready && needsModel(rows))) return;
  showError(''); busy = true; updateTx('Bereite Audio vor …');
  try { await job(); } catch (e) { showError(e.message); } finally { busy = false; updateTx(); }
}

function transmit() {
  const rows = S.rows;
  return run(rows, async () => {
    const clip = await produce(rows, { addToHistory: true, name: S.script });
    showClip(clip); play(clip);
  });
}

function exportRow(i) {
  const rows = [S.rows[i]];
  return run(rows, async () => {
    const clip = await produce(rows, { addToHistory: true });
    await saveClip(clip, clip.name);
  });
}

// One input per {Platzhalter} used in the rows; re-built only when the set of names changes.
let varNames = '';
function renderVars(force) {
  const names = findVars(S.rows.filter((r) => r.kind === 'tts').map((r) => r.text));
  if (!force && names.join('|') === varNames) return;
  varNames = names.join('|');
  el.vars.innerHTML = '';
  el.vars.hidden = !names.length;
  if (!names.length) return;
  const h = document.createElement('span'); h.className = 'vars-title'; h.textContent = 'Platzhalter';
  el.vars.append(h);
  for (const n of names) {
    const l = document.createElement('label'); l.className = 'num-in';
    const span = document.createElement('span'); span.textContent = `{${n}}`;
    const inp = document.createElement('input'); inp.maxLength = 60; inp.spellcheck = false;
    const key = Object.keys(S.vars).find((k) => k.toLowerCase() === n.toLowerCase()) || n;
    inp.value = S.vars[key] || ''; inp.placeholder = n === 'Rufname' ? 'Dodge 5' : '';
    inp.addEventListener('focus', () => pushUndo(), { once: true });
    inp.addEventListener('input', () => { S.vars[key] = inp.value; save(); renderSpoken(); });
    l.append(span, inp);
    el.vars.append(l);
  }
}
el.undo.addEventListener('click', undo);
document.addEventListener('keydown', (e) => {
  // Text fields keep their own Strg+Z; elsewhere it undoes the last script change.
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !/^(TEXTAREA|INPUT|SELECT)$/.test(document.activeElement?.tagName)) { e.preventDefault(); undo(); }
});

function previewRow(i) {
  const rows = [S.rows[i]];
  return run(rows, async () => {
    const clip = await produce(rows, { addToHistory: false });
    play(clip);
    setTimeout(() => URL.revokeObjectURL(clip.url), 60000);
  });
}

el.tx.addEventListener('click', transmit);
el.preview.addEventListener('click', () => {
  const r = activeRow();
  const voice = r?.kind === 'tts' ? r.voice : S.voice;
  const rows = [cleanRow({ voice, text: 'Viper 1-1, radio check, how copy?' })];
  return run(rows, async () => {
    const clip = await produce(rows, { addToHistory: false });
    play(clip);
    setTimeout(() => URL.revokeObjectURL(clip.url), 60000);
  });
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
  el.meta.textContent = `${fmtNum(clip.samples.length / SR_OUT)} s · ${FORMATS[clip.format].label} · ${fmtNum(clip.blob.size / 1024, 0)} KB · ${clip.voiceLabel} · ${PRESETS[clip.preset]?.label ?? 'Originalklang'}`;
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
  if (!clip.originalOnly && 'showSaveFilePicker' in window) {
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
    m.textContent = `${clip.voiceLabel} · ${PRESETS[clip.preset]?.label ?? 'Originalklang'} · ${fmtNum(clip.samples.length / SR_OUT)} s · ${FORMATS[clip.format].label}`;
    t.append(tt, m);
    const d = document.createElement('button'); d.type = 'button'; d.className = 'dl'; d.textContent = 'Speichern';
    d.addEventListener('click', () => saveClip(clip, clip.name).catch((e) => showError(`Speichern fehlgeschlagen: ${e.message}`)));
    li.append(p, t, d);
    el.hist.append(li);
  }
}

/* ---------- Start ---------- */
initControls();
void initOriginals();
renderHistory();
drawWave();
updateTx();
save();
setStatus('Lade Sprachmodell …');
worker.postMessage({ type: 'load', backend: S.cpuOnly ? 'wasm' : 'auto', voices: VOICES.filter((v) => !v.note).map((v) => v.id) });
if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
