// node --test tools/test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as encoders from 'wasm-media-encoders';
import { toSpoken, splitSentences, fileNameFor } from '../js/spoken.js';
import { renderRadio, joinChunks, PRESETS, SR_OUT, peak, resample, matchProfile } from '../js/radio.js';
import { DCS_PROFILE_DB } from '../js/dcs-profile.js';
import { phonemizeSentence, phonemesToIds, isPiper, piperSpeaker } from '../js/piper.js';
import { parseRow, roundPause, formatPause, pauseToken, applyPronunciation, joinParts, assemble, speechRms, findVars, fillVars } from '../js/script.js';
import { encode, encodeWav } from '../js/audio-io.js';
import { cleanClipIds, indexPlayerFiles, resolveClip, joinOriginalClips, originalLibrary } from '../js/originals.js';

test('player folder import indexes original clips and ignores other roles', () => {
  const file = (webkitRelativePath) => ({ webkitRelativePath });
  const files = [file('Archive/Common/Player/Callsign/Dodge.wav'), file('Archive/Common/Player/Messages/IP INBOUND.wav'),
    file('Archive/Common/ATC/Callsign/Dodge.wav')];
  const indexed = indexPlayerFiles(files);
  assert.equal(indexed.size, 2);
  assert.equal(indexed.get('callsign/dodge.wav').file, files[0]);
  assert.throws(() => indexPlayerFiles(files.slice(1)), /Player-Ordner/);
  assert.throws(() => indexPlayerFiles([...files, file('Other/Common/Player/Callsign/Dodge.wav')]), /einzelnen/);
  assert.deepEqual(cleanClipIds(['callsign/dodge.wav', null, 4, 'digit:1', 'digit:11']), ['callsign/dodge.wav', 'digit:1']);
});

test('original library stops waiting for a stalled open and closes a late connection', async (t) => {
  const request = {};
  globalThis.indexedDB = { open: () => request };
  t.after(() => { delete globalThis.indexedDB; });
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const failed = assert.rejects(originalLibrary(), /Speicher antwortet nicht/);
  t.mock.timers.tick(5_000);
  await failed;

  request.result = { close: t.mock.fn() };
  request.onsuccess();
  assert.equal(request.result.close.mock.callCount(), 1);
});

test('original library aborts a stalled save', async (t) => {
  const transaction = { objectStore: () => ({ put: () => ({}) }), abort: t.mock.fn() };
  const db = { transaction: () => transaction, close: t.mock.fn() };
  const request = { result: db };
  globalThis.indexedDB = { open: () => request };
  t.after(() => { delete globalThis.indexedDB; });
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const failed = assert.rejects(originalLibrary(new Map()), /Speicher antwortet nicht/);
  request.onsuccess();
  t.mock.timers.tick(15_000);
  await failed;
  assert.equal(transaction.abort.mock.callCount(), 1);
  assert.equal(db.close.mock.callCount(), 1);
});

test('digits follow their position within runs and use available variants', () => {
  const files = new Map(['1-begin', '1-continue', '1-end', '9-continue'].map((n) => [`digits/${n}.wav`, n]));
  const ids = ['callsign/dodge.wav', 'digit:1', 'digit:1', 'digit:1', 'messages/ip inbound.wav', 'digit:9'];
  assert.deepEqual([1, 2, 3, 5].map((i) => resolveClip(ids, i, files)), ['1-begin', '1-continue', '1-end', '9-continue']);
  assert.equal(resolveClip(['digit:1'], 0, files), '1-end');
});

test('original clips have short gaps and no changes to the input audio', () => {
  const sampleRate = 1000;
  const one = Float32Array.from({ length: 100 }, () => 0.5);
  const two = Float32Array.from({ length: 80 }, () => -0.25);
  const joined = joinOriginalClips([one, two], sampleRate);
  assert.equal(joined.length, 205);
  assert.equal(joined[20], 0.5);
  assert.equal(joined[150], -0.25);
  assert.ok(joined.slice(100, 125).every((n) => !n));
  assert.ok(one.every((n) => n === 0.5));
  assert.equal(joinOriginalClips([new Float32Array(80)], sampleRate).length, 0);
});

test('aviation numbers are read the way pilots say them', () => {
  assert.equal(toSpoken('Viper 1-1, fox 2.'), 'Viper one one, fox 2.');
  assert.equal(toSpoken('heading 270'), 'heading two seven zero');
  assert.equal(toSpoken('bullseye 090/25'), 'bullseye zero niner zero for 25');
  assert.equal(toSpoken('BRAA 090, 15, hot'), 'BRAA zero niner zero, 15, hot');
  assert.equal(toSpoken('angels 20'), 'angels 20');
  assert.equal(toSpoken('bingo is 4.5'), 'bingo is 4.5');
  assert.equal(toSpoken('fuel 1,500'), 'fuel 1,500');
  assert.equal(toSpoken('channel 9'), 'channel niner');
  assert.equal(toSpoken('2-1-3 ready'), 'two one three ready');
  assert.equal(toSpoken('heading 270', { aviation: false }), 'heading 270');
  assert.equal(toSpoken('  “Tally”  ’n  stuff  '), '"Tally" \'n stuff');
  assert.equal(toSpoken(''), '');
});

test('sentences are split, long ones at commas, nothing lost', () => {
  assert.deepEqual(splitSentences('Fox two! Splash one. RTB'), ['Fox two!', 'Splash one.', 'RTB']);
  assert.deepEqual(splitSentences('line one\nline two'), ['line one', 'line two']);
  assert.deepEqual(splitSentences(' ... \n !! '), []);
  const long = Array.from({ length: 40 }, (_, i) => `group ${i} hot`).join(', ') + '.';
  const parts = splitSentences(long, 120);
  assert.ok(parts.length > 1 && parts.every((p) => p.length <= 120));
  assert.equal(parts.join(' ').replace(/\s+/g, ' '), long);
  const noComma = 'a'.repeat(50) + ' ' + 'b'.repeat(300);
  assert.ok(splitSentences(noComma, 120).every((p) => p.length <= 120));
});

test('file names are ASCII without spaces', () => {
  assert.equal(fileNameFor('Viper 1-2, Fox Two!', 'am_michael', 'ogg'), 'viper_1_2_fox_two_michael.ogg');
  assert.equal(fileNameFor('Grüezi Äpfel', 'bm_george', 'wav'), 'gruezi_apfel_george.wav');
  assert.equal(fileNameFor('!!!', '', 'mp3'), 'funkspruch.mp3');
  assert.match(fileNameFor('x'.repeat(300), 'am_puck', 'ogg'), /^[a-z0-9_]{1,52}\.ogg$/);
});

// Broadband stand-in for speech: harmonics up to 10 kHz plus noise, with syllable envelope.
function fakeVoice(sr = 24000, sec = 2, seed = 3) {
  const n = sr * sec, x = new Float32Array(sr / 5 + n + sr / 5);
  let s = seed;
  const r = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
  for (let i = 0; i < n; i++) {
    const t = i / sr, env = 0.5 + 0.5 * Math.sin(2 * Math.PI * 4 * t);
    let v = 0;
    for (let h = 1; h * 120 < 10000; h++) v += Math.sin(2 * Math.PI * 120 * h * t) / h;
    x[sr / 5 + i] = 0.3 * env * v + 0.05 * r();
  }
  return x;
}

// Summed power of every DFT bin in [lo, hi] Hz (Goertzel, 2048-sample blocks).
// A whole band, not one bin: single bins can fall between the test harmonics.
function bandEnergy(x, sr, lo, hi) {
  const N = 2048;
  let total = 0;
  for (let k = Math.ceil((lo * N) / sr); k <= Math.floor((hi * N) / sr); k++) {
    const c = 2 * Math.cos((2 * Math.PI * k) / N);
    for (let o = 0; o + N <= x.length; o += N) {
      let s1 = 0, s2 = 0;
      for (let i = 0; i < N; i++) { const s0 = x[o + i] + c * s1 - s2; s2 = s1; s1 = s0; }
      total += s1 * s1 + s2 * s2 - c * s1 * s2;
    }
  }
  return total;
}
const db = (a, b) => 10 * Math.log10(a / b);

for (const preset of Object.keys(PRESETS)) {
  for (const mask of [true, false]) {
    test(`radio chain "${preset}" mask=${mask}: clean output`, () => {
      const v = fakeVoice();
      const out = renderRadio(v, 24000, { preset, mask, squelch: true, cockpit: 0.5, seed: 7 });
      assert.ok(out.every(Number.isFinite), 'no NaN/Infinity');
      assert.ok(peak(out) <= 0.8915 && peak(out) > 0.85, `peak ${peak(out)}`);
      const sec = out.length / SR_OUT;
      // 2 s speech + 2 × 0.5 s pause + key-up and squelch tail
      assert.ok(sec > 3 && sec < 3.8, `length ${sec}s`);
      if (preset !== 'leicht') {
        // The test signal has 8 dB more energy below 200 Hz than in the speech band.
        const mid = bandEnergy(out, SR_OUT, 600, 2600);
        assert.ok(db(mid, bandEnergy(out, SR_OUT, 60, 200)) > 20, 'low end removed');
        assert.ok(db(mid, bandEnergy(out, SR_OUT, 6000, 11000)) > 25, 'top end removed');
      }
      // Same seed, same file: renders are reproducible.
      const again = renderRadio(v, 24000, { preset, mask, squelch: true, cockpit: 0.5, seed: 7 });
      assert.deepEqual(again, out);
    });
  }
}

test('squelch tail is present at the end, absent when switched off', () => {
  const v = fakeVoice();
  const rms = (x, a, b) => Math.sqrt(x.slice(a, b).reduce((s, y) => s + y * y, 0) / (b - a));
  const on = renderRadio(v, 24000, { preset: 'standard', squelch: true, seed: 1 });
  const off = renderRadio(v, 24000, { preset: 'standard', squelch: false, seed: 1 });
  const lastOn = rms(on, on.length - SR_OUT * 0.2, on.length - SR_OUT * 0.06);
  const lastOff = rms(off, off.length - SR_OUT * 0.03, off.length);
  assert.ok(lastOn > 0.05, `tail rms ${lastOn}`);
  assert.ok(lastOff < 0.02, `no tail rms ${lastOff}`);
  assert.ok(on.length - off.length > SR_OUT * 0.15);
});

test('empty speech fails loudly', () => {
  assert.throws(() => renderRadio(new Float32Array(2400), 24000), /leer/);
});

test('joinChunks trims and inserts gaps', () => {
  const a = new Float32Array(2400).fill(0.5), z = new Float32Array(9600);
  const out = joinChunks([Float32Array.from([...z, ...a, ...z]), a], 24000, 100);
  // chunk 1: 120 ms margin (2880) + 2400 + 2880; gap 2400; chunk 2: 2400
  assert.equal(out.length, 2880 + 2400 + 2880 + 2400 + 2400);
  assert.equal(joinChunks([z], 24000).length, 0);
});

test('resample keeps duration', () => {
  const x = new Float32Array(24000);
  assert.equal(resample(x, 24000, 44100).length, 44100);
});

test('WAV header: 16-bit PCM mono 44.1 kHz', () => {
  const w = encodeWav(new Float32Array([0, 1, -1, 2]), 44100);
  const v = new DataView(w.buffer);
  assert.equal(String.fromCharCode(...w.slice(0, 4)), 'RIFF');
  assert.equal(v.getUint16(20, true), 1);
  assert.equal(v.getUint16(22, true), 1);
  assert.equal(v.getUint32(24, true), 44100);
  assert.equal(v.getUint16(34, true), 16);
  assert.equal(v.getInt16(46, true), 32767);
  assert.equal(v.getInt16(48, true), -32768);
  assert.equal(v.getInt16(50, true), 32767, 'clipped, not wrapped');
});

test('OGG is Vorbis, MP3 has a frame sync', async () => {
  const out = renderRadio(fakeVoice(), 24000, { seed: 2 });
  const ogg = await encode('ogg', out, SR_OUT, encoders);
  assert.equal(String.fromCharCode(...ogg.slice(0, 4)), 'OggS');
  assert.ok(Buffer.from(ogg.slice(0, 200)).includes(Buffer.from('\x01vorbis', 'latin1')), 'Vorbis id header');
  assert.ok(ogg.length > 2000 && ogg.length < 200000, `ogg ${ogg.length} bytes`);
  const mp3 = await encode('mp3', out, SR_OUT, encoders);
  const b = Buffer.from(mp3);
  const sync = b.findIndex((x, i) => x === 0xff && (b[i + 1] & 0xe0) === 0xe0);
  assert.ok(sync >= 0 && sync < 1000, 'MPEG frame sync near start');
  await assert.rejects(encode('flac', out, SR_OUT, encoders), /Unbekannt/);
});

test('Piper: clause marks are put back the way piper-tts does', async () => {
  const calls = [];
  const fake = async (t) => { calls.push(t); return [t.toUpperCase()]; };
  assert.equal(await phonemizeSentence('Texaco, Dodge five. Request landing!', fake), 'TEXACO, DODGE FIVE.REQUEST LANDING!');
  assert.deepEqual(calls, ['Texaco', 'Dodge five', 'Request landing']);
  assert.equal(await phonemizeSentence('bingo; rtb: now?', fake), 'BINGO; RTB: NOW?');
  assert.equal(await phonemizeSentence('Winchester', fake), 'WINCHESTER');
  assert.equal(await phonemizeSentence('', fake), '');
});

test('Piper: phoneme ids are ^ _ p _ … $ with NFD code points, unknown ones skipped', () => {
  const map = { '^': [1], '_': [0], '$': [2], a: [14], 'ˈ': [120], 'ɛ': [61], '̃': [141], ' ': [3] };
  assert.deepEqual(phonemesToIds('a ˈɛ', map), [1, 0, 14, 0, 3, 0, 120, 0, 61, 0, 2]);
  assert.deepEqual(phonemesToIds('ã', map), [1, 0, 14, 0, 141, 0, 2]); // ã -> a + combining tilde
  assert.deepEqual(phonemesToIds('a#', map), [1, 0, 14, 0, 2]);
  assert.ok(isPiper('piper:182') && !isPiper('am_michael') && !isPiper('piper:'));
  assert.equal(piperSpeaker('piper:182'), 182);
});

test('DCS profile: output spectrum follows the measured in-game curve', () => {
  const n = SR_OUT * 3;
  let seed = 5;
  const r = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
  const noise = Float32Array.from({ length: n }, r);
  const out = matchProfile(noise);
  assert.equal(out.length, n);
  assert.ok(out.every(Number.isFinite));
  // Band levels relative to 1-2 kHz must match the profile within 3 dB.
  const prof = (lo, hi) => { let s = 0; for (let k = Math.ceil(lo * 2048 / SR_OUT); k <= Math.floor(hi * 2048 / SR_OUT); k++) s += 10 ** (DCS_PROFILE_DB[k] / 10); return s; };
  const ref = [1000, 2000];
  for (const [lo, hi] of [[100, 300], [400, 800], [2000, 3000], [3000, 3600], [5000, 8000]]) {
    const want = db(prof(lo, hi), prof(...ref)), got = db(bandEnergy(out, SR_OUT, lo, hi), bandEnergy(out, SR_OUT, ...ref));
    assert.ok(Math.abs(want - got) < 3, `${lo}-${hi} Hz: profile ${want.toFixed(1)} dB, output ${got.toFixed(1)} dB`);
  }
});

test('pauses: 0,5 s steps, German comma, clamped', () => {
  assert.equal(roundPause(1.26), 1.5); assert.equal(roundPause('2,2'), 2); assert.equal(roundPause(-1), 0);
  assert.equal(roundPause(99), 10); assert.equal(roundPause('x'), 0);
  assert.equal(formatPause(1.5), '1,5 s'); assert.equal(pauseToken(2), '[2,0 s]');
});

test('pause tokens split a row; tokens at the edges become lead and tail', () => {
  assert.deepEqual(parseRow('Texaco, Dodge 5. [1,5 s] Request landing.'),
    { lead: 0, parts: [{ text: 'Texaco, Dodge 5.', pauseAfter: 1.5 }, { text: 'Request landing.', pauseAfter: 0 }], tail: 0 });
  assert.deepEqual(parseRow('[1 s]Fox 2![2s][0.5] Splash one. [3 s]'),
    { lead: 1, parts: [{ text: 'Fox 2!', pauseAfter: 2.5 }, { text: 'Splash one.', pauseAfter: 0 }], tail: 3 });
  // "[9 s]" must not become "[niner s]" and "1,5" is not a clause comma: tokens leave the text entirely.
  assert.ok(parseRow('Two, spike 270 [9 s] copy').parts.every((p) => !/[|]/.test(p.text)));
  assert.deepEqual(parseRow('   '), { lead: 0, parts: [], tail: 0 });
  assert.deepEqual(parseRow('[2 s]'), { lead: 0, parts: [], tail: 2 });
});

test('pronunciation list replaces whole words only', () => {
  const list = [{ from: 'Mozdok', to: 'Moz dock' }, { from: 'IP', to: 'eye pee' }, { from: '', to: 'x' }];
  assert.equal(applyPronunciation('mozdok tower, IP inbound, SHIP', list), 'Moz dock tower, eye pee inbound, SHIP');
  assert.equal(applyPronunciation('Nalchik', []), 'Nalchik');
});

const tone = (sr, sec, amp = 0.5) => Float32Array.from({ length: Math.round(sr * sec) }, (_, i) => amp * Math.sin(2 * Math.PI * 220 * i / sr));
const silentRuns = (x, sr, thr = 0.01) => { // lengths (s) of quiet stretches between sound
  const out = []; let q = 0, seen = false;
  for (const v of x) { if (Math.abs(v) < thr) q++; else { if (seen && q) out.push(q / sr); q = 0; seen = true; } }
  return out.filter((d) => d > 0.05);
};

test('inline pause: the silence between the parts is the token length', () => {
  const sr = 24000, z = new Float32Array(sr / 2);
  const a = Float32Array.from([...z, ...tone(sr, 0.6), ...z]);
  const out = joinParts([{ audio: a, pauseAfter: 1.5 }, { audio: a, pauseAfter: 0 }], sr);
  const gaps = silentRuns(out, sr);
  assert.equal(gaps.length, 1);
  assert.ok(Math.abs(gaps[0] - 1.5) < 0.1, `gap ${gaps[0]}`);
});

test('assemble: pause measured word to word, rows at equal loudness', () => {
  const sr = 44100, z = new Float32Array(sr * 0.3);
  const row = (amp) => { const x = Float32Array.from([...z, ...tone(sr, 0.8, amp), ...z]); return { x, speechStart: z.length, speechEnd: z.length + Math.round(sr * 0.8) }; };
  const out = assemble([{ ...row(0.8), pauseAfter: 2 }, { ...row(0.1), pauseAfter: 0 }], sr);
  const gaps = silentRuns(out, sr);
  assert.equal(gaps.length, 1);
  assert.ok(Math.abs(gaps[0] - 2) < 0.05, `gap ${gaps[0]}`);
  const first = speechRms(out.subarray(z.length, z.length + sr * 0.8), sr);
  const second = speechRms(out.subarray(out.length - z.length - sr * 0.8, out.length - z.length), sr);
  assert.ok(Math.abs(20 * Math.log10(first / second)) < 0.5, 'equal loudness');
  assert.ok(peak(out) <= 0.8915);
  assert.equal(assemble([], sr).length, 0);
});

test('radio render reports where the words are', () => {
  const v = fakeVoice();
  const out = renderRadio(v, 24000, { preset: 'dcs', padStartMs: 0, padEndMs: 0, seed: 1 });
  assert.ok(out.speechStart > 0 && out.speechEnd > out.speechStart && out.speechEnd < out.length);
  assert.ok(Math.abs((out.speechEnd - out.speechStart) / SR_OUT - 2) < 0.05, 'covers the 2 s of speech');
  const padded = renderRadio(v, 24000, { preset: 'dcs', seed: 1 });
  assert.ok(Math.abs((padded.speechStart - out.speechStart) / SR_OUT - 0.5) < 0.01, '0.5 s keyed lead by default');
});

test('placeholders: found once, filled case-insensitively, unknown ones stay', () => {
  assert.deepEqual(findVars(['{Rufname}, {Flugplatz} tower', '{rufname} inbound', 'no vars', '{ Flug Platz }']), ['Rufname', 'Flugplatz', 'Flug Platz']);
  assert.equal(fillVars('{Flugplatz} tower, {RUFNAME}, request takeoff.', { rufname: 'Dodge 5', Flugplatz: 'Nalchik' }), 'Nalchik tower, Dodge 5, request takeoff.');
  assert.equal(fillVars('{Rufname} {Unbekannt}', { Rufname: ' ' }), '{Rufname} {Unbekannt}');
  assert.deepEqual(findVars(['[1,5 s] {}']), []);
});
