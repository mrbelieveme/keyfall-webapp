/* MIDI: Datei schreiben (120 BPM, Zeiten exakt in Sekunden) und Noten mit
   Flügel-Samples im Takt der Audiowiedergabe abspielen. */
(function (G) {
  // ---- Standard-MIDI-Datei (Format 0), 1 Tick = 1/960 s ----
  function toFile(notes, pedal) {
    const tps = 960, ev = [];
    for (const n of notes) { ev.push([Math.round(n.start * tps), 0x90, n.pitch, Math.max(1, Math.min(127, n.vel))]); ev.push([Math.round(Math.max(n.end, n.start + 0.03) * tps), 0x80, n.pitch, 0]); }
    for (const p of pedal) { ev.push([Math.round(p.start * tps), 0xb0, 64, 127]); ev.push([Math.round(p.end * tps), 0xb0, 64, 0]); }
    ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const vlq = (x) => { const b = [x & 0x7f]; while ((x >>= 7)) b.unshift((x & 0x7f) | 0x80); return b; };
    const trk = [0, 0xff, 0x51, 3, 0x07, 0xa1, 0x20, 0, 0xc0, 0]; let last = 0;   // 500000 us/Viertel = 120 BPM, Programm 0 = Flügel
    for (const [t, st, p, v] of ev) { trk.push(...vlq(t - last), st, p, v); last = t; }
    trk.push(0, 0xff, 0x2f, 0);
    const n = trk.length;
    return new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 1, 0xe0, 0x4d, 0x54, 0x72, 0x6b, n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255, ...trk]);
  }

  // ---- Klavier: aufgenommene Flügel-Samples (Salamander Grand Piano, Alexander Holm, CC BY 3.0),
  //      alle 3 Halbtöne ein Sample, dazwischen per Tonhöhenverschiebung; folgt der Medienzeit ----
  class Player {
    constructor(url) { this.url = url; this.ac = null; this.samples = null; this.voices = new Map(); this.held = new Map(); this.cursor = 0; }
    init() {                                               // AudioContext anlegen und Samples laden (einmalig)
      if (this.ac) return this.ready;
      const ac = this.ac = new (G.AudioContext || G.webkitAudioContext)();
      this.out = ac.createDynamicsCompressor(); this.out.connect(ac.destination);
      return this.ready = (async () => {
        const json = await (await fetch(this.url)).json();
        this.samples = await Promise.all(Object.entries(json).map(async ([p, b64]) => {
          const bin = atob(b64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
          const buf = await new Promise((res, rej) => ac.decodeAudioData(u.buffer, res, rej));
          const x = buf.getChannelData(0); let mx = 0; for (const v of x) mx = Math.max(mx, Math.abs(v));
          let i = 0; while (i < x.length && Math.abs(x[i]) < mx * 0.02) i++;      // Stille vor dem Anschlag überspringen
          return { p: +p, buf, off: Math.max(0, i / buf.sampleRate - 0.002) };
        }));
      })();
    }
    start() { this.init(); if (this.ac.state !== 'running') this.ac.resume(); }   // aus einer Nutzer-Geste (iOS)
    reset(t) {                                             // Sprung, Pause, Tempowechsel: alles abdämpfen
      this.cursor = t; if (!this.ac) return;
      for (const v of this.voices.values()) this.release(v, this.ac.currentTime, 0.03);
      for (const h of this.held.values()) this.release(h.v, this.ac.currentTime, 0.08);
      this.held.clear();
    }
    // Abdämpfen; stop() nur einmal je Stimme (Safari wirft beim zweiten Aufruf und die Stimme liefe weiter)
    release(v, at, tc = 0.1) {
      v.g.gain.cancelScheduledValues(at); v.g.gain.setTargetAtTime(0, at, tc);
      if (v.stopAt > at + tc * 8) { v.stopAt = at + tc * 8; try { v.src.stop(v.stopAt); } catch (e) { /* nichts */ } }
    }
    // t: aktuelle Medienzeit, rate: Abspieltempo, limit: Loop-Ende
    tick(notes, pedal, t, rate, limit) {
      if (!this.samples || this.ac.state !== 'running') return;
      const ac = this.ac, horizon = Math.min(t + 0.2 * rate, limit);
      let lo = 0, hi = notes.length;                       // erste Note mit start >= cursor
      while (lo < hi) { const m = (lo + hi) >> 1; if (notes[m].start < this.cursor) lo = m + 1; else hi = m; }
      for (let i = lo; i < notes.length && notes[i].start < horizon; i++) {
        const n = notes[i], at = ac.currentTime + Math.max(0, n.start - t) / rate;
        let end = n.end;                                   // Haltepedal hält den Ton bis zum Loslassen
        for (const p of pedal) if (p.start <= end && p.end > end) { end = p.end; break; }
        const old = this.voices.get(n.pitch); if (old) this.release(old, at, 0.05);
        this.voices.set(n.pitch, this.voice(n.pitch, n.vel / 127, at, at + (end - n.start) / rate));
      }
      this.cursor = Math.max(this.cursor, horizon);
    }
    // beim Spulen im Notenfall: jede Note klingt, solange ihr Balken über der Klaviatur steht
    hold(active) {
      if (!this.samples || this.ac.state !== 'running') return;
      const now = this.ac.currentTime, want = new Map(active.map((n) => [n.pitch, n]));
      for (const [p, h] of this.held) if (want.get(p) !== h.n) { this.release(h.v, now); this.held.delete(p); }
      for (const [p, n] of want) if (!this.held.has(p)) this.held.set(p, { n, v: this.voice(p, n.vel / 127, now, Infinity) });
    }
    voice(p, v, at, off) {
      const ac = this.ac, s = this.samples.reduce((a, b) => Math.abs(b.p - p) < Math.abs(a.p - p) ? b : a);
      const src = ac.createBufferSource(), lp = ac.createBiquadFilter(), g = ac.createGain();
      src.buffer = s.buf; src.playbackRate.value = 2 ** ((p - s.p) / 12);
      lp.frequency.value = 700 * 2 ** (v * 4.8);          // leise Töne klingen dunkler
      g.gain.value = 0.15 + 0.85 * v * v;
      src.connect(lp).connect(g).connect(this.out);
      const vc = { src, g, stopAt: Infinity }; src.start(at, s.off); if (off < Infinity) this.release(vc, Math.max(off, at + 0.05));
      src.onended = () => { g.disconnect(); if (this.voices.get(p) === vc) this.voices.delete(p); };
      return vc;
    }
  }

  G.MIDI = { toFile, Player };
})(globalThis);
