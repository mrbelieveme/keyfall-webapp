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
- Notenblatt (Violin- und Bassschlüssel) mit automatisch erkanntem Tempo, Takt und Tonart; Export als PDF und MusicXML
- Aufnahme direkt übers Mikrofon
- Ton aus einem Video-Link (YouTube, Instagram): am Computer (Chrome/Edge) wird der Ton des Video-Tabs aufgenommen, auf iPad/iPhone über die Bildschirmaufnahme; direkte Links auf Audiodateien werden geladen. Keyfall lädt nichts von YouTube oder Instagram herunter.
- Läuft nach dem ersten Laden auch offline; die Audiodatei verlässt das Gerät nie

## Technik
- `tk.js` – Transkun 2.0 in JavaScript (Merkmale, Semi-CRF-Dekodierung, Segmente), abgeglichen mit dem PyTorch-Original
- `engine.js` – Erkennung in einem Web Worker mit ONNX Runtime Web (WebAssembly, mehrere Kerne)
- `midi.js` – MIDI-Datei schreiben und Flügel-Samples synchron zur Wiedergabe abspielen
- `score.js` – aus MIDI ein Notenblatt: Schlagerkennung, Taktart, Quantisierung auf Sechzehntel, Aufteilung auf zwei Hände, Tonart, MusicXML
- `lib/` – Notensatz und PDF (OpenSheetMusicDisplay, jsPDF, svg2pdf.js), wird erst beim Öffnen des Notenblatts geladen
- `sw.js` – Offline-Speicher und Cross-Origin-Isolation
- `models/` – Transkun-Netze als ONNX (16-Bit-Gewichte)

## Lizenzen und Quellen
- Transkun – Yujia Yan, Zhiyao Duan, MIT-Lizenz: https://github.com/Yujia-Yan/Transkun
- ONNX Runtime Web – Microsoft, MIT-Lizenz
- Salamander Grand Piano – Alexander Holm, CC BY 3.0 (über Tone.js-Audio)
- Manrope – Mikhail Sharanda, SIL Open Font License 1.1
- OpenSheetMusicDisplay – PhonicScore, BSD-3-Clause
- jsPDF – MIT-Lizenz; svg2pdf.js – yWorks, MIT-Lizenz (Lizenztexte in `lib/LICENSES.txt`)
