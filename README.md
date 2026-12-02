# Keyfall

Klavieraufnahmen in MIDI verwandeln – direkt im Browser, auf iPad, Mac und PC.
Die Noten fallen auf eine Klaviatur, du kannst Tempo ändern, Stellen loopen und
die erkannte MIDI-Spur mit Flügelklang abspielen.

**Öffnen:** https://mrbelieveme.github.io/keyfall-webapp/
Auf dem iPad in Safari: Teilen → „Zum Home-Bildschirm“.

## Funktionen
- Audio oder Video wählen (MP3, M4A, WAV, MP4, MOV, auch iPad-Bildschirmaufnahmen)
- Erkennung mit dem Transkun-Modell (Noten, Anschlagstärke, Haltepedal)
- Fallende Noten auf einer echten Klaviatur, Spulen durch Ziehen
- Tempo 25–150 %, Loop (Kachel oder Ziehen auf der Zeitleiste)
- Wiedergabe: Aufnahme, MIDI oder beides
- MIDI-Datei speichern
- Läuft nach dem ersten Laden auch offline; die Audiodatei verlässt das Gerät nie

## Technik
- `tk.js` – Transkun 2.0 in JavaScript (Merkmale, Semi-CRF-Dekodierung, Segmente), abgeglichen mit dem PyTorch-Original
- `engine.js` – Erkennung in einem Web Worker mit ONNX Runtime Web (WebAssembly, mehrere Kerne)
- `midi.js` – MIDI-Datei schreiben und Flügel-Samples synchron zur Wiedergabe abspielen
- `sw.js` – Offline-Speicher und Cross-Origin-Isolation
- `models/` – Transkun-Netze als ONNX (16-Bit-Gewichte)

## Lizenzen und Quellen
- Transkun – Yujia Yan, Zhiyao Duan, MIT-Lizenz: https://github.com/Yujia-Yan/Transkun
- ONNX Runtime Web – Microsoft, MIT-Lizenz
- Salamander Grand Piano – Alexander Holm, CC BY 3.0 (über Tone.js-Audio)
- Manrope – Mikhail Sharanda, SIL Open Font License 1.1
