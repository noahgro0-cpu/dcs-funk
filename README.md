# Funkspruch-Studio

Verwandelt englischen Text in realistische Pilotenfunksprüche (OGG, WAV oder MP3) für DCS-World-Missionen.
Läuft komplett im Browser: kein Abo, kein API-Schlüssel, keine Kosten, nach dem ersten Laden auch offline.

## Bedienung

- **Drehbuch:** beliebig viele Zeilen, jede mit eigener Stimme. «Funkspruch erzeugen» macht daraus **eine** Tonspur.
- **Pausen:** «Pause danach» je Zeile in 0,5-s-Schritten (0–10 s); im Text eine Pause mit `[1,5 s]` (Knopf «⏸ Pause»).
  Gemessen wird von Wort zu Wort; alle Zeilen werden auf gleiche Sprachlautstärke gebracht (`js/script.js`).
- **Schnellbausteine:** ☆ speichert eine Zeile als Baustein; Klick fügt ihn in die markierte Zeile ein, mit jeder Stimme nutzbar.
- **Dodge-Originalaufnahmen.** Einmal den entpackten Ordner `Sounds/Speech/Sound/RUS/Common/Player` wählen. Klicks setzen Originalclips in die markierte Originalzeile ein. Ziffern verwenden die passende Anfangs-, Mittel- oder Endvariante. Die Clips liegen im Browser und werden ohne zusätzlichen Funkfilter abgespielt. Gesicherte Drehbücher enthalten die Dateiverweise. Auf einem anderen Gerät den Ordner erneut wählen. [Englisches Funkarchiv](https://files.digitalcombatsimulator.com/en/files/1412070/)
- **Audiodatei als Zeile:** vorhandene WAV/OGG/MP3 einfügen und zuschneiden (ohne Funkeffekt, bleibt nur bis zum Neuladen im Speicher).
- **Drehbücher, Aussprache-Liste, Datensicherung:** gespeichert im Browser (localStorage); «Daten sichern» schreibt alles in eine JSON-Datei zum Übertragen.

## Wie es funktioniert

1. **Sprache:** [Kokoro-82M](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX) (Apache 2.0) über `kokoro-js` im Browser.
   Mit Grafikkarte (WebGPU) wird das volle Modell geladen (~330 MB), sonst die kompakte Variante (~90 MB, Prozessor).
   Der Download erfolgt einmalig von Hugging Face und bleibt danach im Browser gespeichert.
   Zusätzlich die Stimme **Piper 182** ([Piper](https://github.com/OHF-Voice/piper1-gpl), Modell `en_US-libritts_r-medium`, Sprecher 182 aus LibriTTS-R):
   von 904 Sprechern kam sie dem Piloten im Spiel am nächsten. Sie lädt beim ersten Gebrauch (~80 MB, `js/piper.js`).
2. **Textaufbereitung** (`js/spoken.js`): «1-1» wird zu «one one», «270» zu «two seven zero», «090/25» zu «zero niner zero for 25».
   Jeder Satz wird einzeln gesprochen, weil das Modell zu lange Eingaben sonst stillschweigend abschneidet.
3. **Funkeffekt** (`js/radio.js`, reines JS): Sauerstoffmaske, Cockpitlärm, Mikrofonsättigung, Kompressor,
   Funkband 300–3400 Hz, Rauschen, Fading und Knacken je nach Qualität, Sendeklick und Rauschende (Squelch).
   Profil **DCS**: gleicht den Frequenzverlauf an die gemessene Kurve der Pilotenstimme im Spiel an (`js/dcs-profile.js`, nur eine Kurve, keine Sprachaufnahme).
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
- `vendor/ort.wasm.min.mjs`: [onnxruntime-web](https://www.npmjs.com/package/onnxruntime-web) 1.22.0-dev, MIT (die .wasm-Datei kommt in derselben Version von jsDelivr)
- `vendor/phonemizer.js`: [phonemizer](https://www.npmjs.com/package/phonemizer) 1.2.1, Apache-2.0 (espeak-ng, GPL-3.0)
- Stimme Piper 182: Modell [rhasspy/piper-voices `en_US-libritts_r-medium`](https://huggingface.co/rhasspy/piper-voices), trainiert auf [LibriTTS-R](http://www.openslr.org/141/) (CC BY 4.0, Koizumi et al. 2023), wird zur Laufzeit von Hugging Face geladen

## Installation beim Nutzer

1. Die Adresse der Seite in **Microsoft Edge** oder **Google Chrome** öffnen.
2. Warten, bis oben rechts «Bereit» steht (beim ersten Mal 1–5 Minuten, je nach Internet).
3. Edge: Menü «…» → «Apps» → «Diese Website als App installieren». Chrome: Symbol rechts in der Adresszeile → «Installieren».
4. Die App erscheint danach im Startmenü und kann an die Taskleiste angeheftet werden.
