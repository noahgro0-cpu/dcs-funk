# Funkspruch-Studio

Verwandelt englischen Text in realistische Pilotenfunksprüche (OGG, WAV oder MP3) für DCS-World-Missionen.
Läuft komplett im Browser: kein Abo, kein API-Schlüssel, keine Kosten, nach dem ersten Laden auch offline.

## Wie es funktioniert

1. **Sprache:** [Kokoro-82M](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX) (Apache 2.0) über `kokoro-js` im Browser.
   Mit Grafikkarte (WebGPU) wird das volle Modell geladen (~330 MB), sonst die kompakte Variante (~90 MB, Prozessor).
   Der Download erfolgt einmalig von Hugging Face und bleibt danach im Browser gespeichert.
2. **Textaufbereitung** (`js/spoken.js`): «1-1» wird zu «one one», «270» zu «two seven zero», «090/25» zu «zero niner zero for 25».
   Jeder Satz wird einzeln gesprochen, weil das Modell zu lange Eingaben sonst stillschweigend abschneidet.
3. **Funkeffekt** (`js/radio.js`, reines JS): Sauerstoffmaske, Cockpitlärm, Mikrofonsättigung, Kompressor,
   Funkband 300–3400 Hz, Rauschen, Fading und Knacken je nach Qualität, Sendeklick und Rauschende (Squelch).
4. **Datei** (`js/audio-io.js`): WAV selbst geschrieben, OGG Vorbis und MP3 über `wasm-media-encoders`. Ausgabe: mono, 44,1 kHz.

DCS liest im Missionseditor laut Community **WAV und OGG**, kein MP3. Standardformat ist deshalb OGG.

## Entwicklung

```bash
npm install          # Abhängigkeiten (nur für Tests, Hörproben, vendor/)
npm test             # Tests: Textregeln, Effektkette, Dateiformate
npm run vendor       # Browser-Bundles nach vendor/ kopieren
npm run samples      # Hörproben nach samples/ rendern (Node, lädt das Modell)
npm run serve        # http://localhost:8642/
```

Die Seite ist statisch (keine Build-Stufe) und lässt sich auf jedem HTTPS-Webspace betreiben, z. B. GitHub Pages.
Installierbar als App (PWA) erst über HTTPS; `localhost` genügt zum Testen.

Hörproben aus genau dieser Effektkette liegen in `samples/`.

## Drittsoftware

- `vendor/kokoro.web.js`: [kokoro-js](https://www.npmjs.com/package/kokoro-js) 1.2.1, Apache-2.0 (bündelt Transformers.js, Apache-2.0)
- `vendor/wasm-media-encoders.mjs`: [wasm-media-encoders](https://www.npmjs.com/package/wasm-media-encoders) 0.7.0, MIT (enthält LAME, LGPL, und libvorbis, BSD)
- Sprachmodell Kokoro-82M: Apache-2.0, wird zur Laufzeit von Hugging Face geladen

## Installation beim Nutzer

1. Die Adresse der Seite in **Microsoft Edge** oder **Google Chrome** öffnen.
2. Warten, bis oben rechts «Bereit» steht (beim ersten Mal 1–5 Minuten, je nach Internet).
3. Edge: Menü «…» → «Apps» → «Diese Website als App installieren». Chrome: Symbol rechts in der Adresszeile → «Installieren».
4. Die App erscheint danach im Startmenü und kann an die Taskleiste angeheftet werden.
