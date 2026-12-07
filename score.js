/* Keyfall – aus gespielten MIDI-Noten ein Notenblatt (MusicXML) machen.
   1. Schläge finden (Tempo per Autokorrelation, Schläge per dynamischer Programmierung, folgt Rubato)
   2. Taktart (2/4, 3/4, 4/4) und Taktanfang über betonte Schläge
   3. Anschläge auf Sechzehntel runden, Notenlängen bis zum nächsten Anschlag
   4. Aufteilen auf rechte/linke Hand (Violin-/Bassschlüssel)
   5. Tonart (Krumhansl-Schmuckler) und passende Schreibweise (Fis/Ges)
   6. In Takte zerlegen, Überbindungen, Pausen, MusicXML schreiben */
(function (G) {
  const FPS = 100;

  // ---------- 1. Schläge ----------
  function onsetStrength(notes, len) {   // Anschlagsstärke über der Zeit, gaußgeglättet (σ = 30 ms)
    const o = new Float32Array(len);
    for (const n of notes) { const i = Math.round(n.start * FPS); if (i >= 0 && i < len) o[i] += 0.3 + n.vel / 127; }
    const sg = 3, r = 9, k = []; for (let j = -r; j <= r; j++) k.push(Math.exp(-j * j / 2 / sg / sg));
    const s = new Float32Array(len);
    for (let i = 0; i < len; i++) if (o[i]) for (let j = -r; j <= r; j++) if (i + j >= 0 && i + j < len) s[i + j] += o[i] * k[j + r];
    return s;
  }
  function estimatePeriod(oss) {          // Schlagdauer in Frames (Autokorrelation); Vorliebe für ca. 105 BPM
    const ac = new Float64Array(130);
    for (let lag = 25; lag < 130; lag++) { let a = 0; for (let i = lag; i < oss.length; i++) a += oss[i] * oss[i - lag]; ac[lag] = a / (oss.length - lag); }
    let best = 60, bestV = -Infinity;
    for (let lag = 33; lag <= 120; lag++) {             // 180 … 50 BPM
      const bpm = 6000 / lag, w = Math.exp(-0.5 * (Math.log2(bpm / 105) / 0.8) ** 2), v = w * ac[lag];
      if (v > bestV && ac[lag] >= ac[lag - 1] && ac[lag] >= ac[lag + 1]) { bestV = v; best = lag; }
    }
    const a = ac[best - 1], b = ac[best], c = ac[best + 1], d = a - 2 * b + c;     // Feinabstimmung zwischen Frames
    return d < 0 ? best + 0.5 * (a - c) / d : best;
  }
  function trackBeats(oss, tau, alpha = 400) {
    const n = oss.length, score = new Float32Array(n), prev = new Int32Array(n).fill(-1);
    let mx = 0; for (const v of oss) mx = Math.max(mx, v); const o = oss.map((v) => v / (mx || 1));
    for (let t = 0; t < n; t++) {
      let best = 0, bp = -1;
      for (let p = t - Math.round(2 * tau); p <= t - Math.round(tau / 2); p++) {
        if (p < 0) continue;
        const v = score[p] - alpha / 100 * Math.log((t - p) / tau) ** 2;
        if (bp < 0 || v > best) { best = v; bp = p; }
      }
      score[t] = o[t] + (bp >= 0 ? Math.max(0, best) : 0); prev[t] = bp >= 0 && best > 0 ? bp : -1;
    }
    // bestes Ende in der letzten Schlagdauer
    let end = n - 1; for (let t = Math.max(0, n - Math.round(tau)); t < n; t++) if (score[t] > score[end]) end = t;
    const beats = []; for (let t = end; t >= 0; t = prev[t]) beats.unshift(t / FPS);
    return beats;
  }

  // ---------- 2. Taktart ----------
  // fb: Schlag des ersten Tons; firstBeat: vom Nutzer gewählte Zählzeit des ersten Tons (1 … M)
  function meter(beats, notes, force, fb, firstBeat) {
    const acc = new Float32Array(beats.length), bi = (t) => { let lo = 0, hi = beats.length - 1;
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (beats[m] <= t + 0.07) lo = m; else hi = m - 1; } return Math.abs(beats[lo] - t) < 0.07 ? lo : -1; };
    // Betonung je Schlag: lautester Anschlag, neuer tiefer Basston, längste dort beginnende Note
    const lo = new Float32Array(beats.length).fill(128), vmax = new Float32Array(beats.length), dmax = new Float32Array(beats.length);
    for (const n of notes) { const i = bi(n.start); if (i < 0) continue; lo[i] = Math.min(lo[i], n.pitch); vmax[i] = Math.max(vmax[i], n.vel / 127);
      dmax[i] = Math.max(dmax[i], Math.min(4, (n.end - n.start) / ((beats[Math.min(i + 1, beats.length - 1)] - beats[i]) || 0.5))); }
    for (let i = 0; i < beats.length; i++) if (lo[i] < 128) {
      const nb = [i - 2, i - 1, i + 1, i + 2].filter((j) => j >= 0 && j < beats.length && lo[j] < 128).map((j) => lo[j]);
      const bass = nb.length && lo[i] < Math.min(...nb) ? 1 : nb.length && lo[i] <= Math.min(...nb) ? 0.5 : 0;
      acc[i] = vmax[i] + bass + 0.5 * dmax[i]; }
    const cands = force ? [force] : [4, 3, 2];
    let best = { M: 4, phase: 0, v: -Infinity };
    for (const M of cands) for (let ph = 0; ph < M; ph++) {
      if (firstBeat && ph !== (((fb - (firstBeat - 1)) % M) + M) % M) continue;
      let s = 0, c = 0, all = 0; for (let i = 0; i < acc.length; i++) { all += acc[i]; if ((i - ph) % M === 0) { s += acc[i]; c++; } }
      const v = c ? s / c - all / acc.length : 0;
      const pen = M === 3 ? 0.08 : M === 2 ? 0.12 : 0;   // im Zweifel 4/4
      const start1 = ((fb - ph) % M + M) % M === 0 ? 0.15 : 0;   // im Zweifel beginnt die Musik auf der 1 (kein Auftakt)
      if (v - pen + start1 > best.v) best = { M, phase: ph, v: v - pen + start1 };
    }
    return best;
  }

  // ---------- 5. Tonart ----------
  const MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const MIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  const FIFTHS_MAJ = [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5];        // Tonika C, Des, D, Es, E, F, Fis, G, As, A, B, H
  function key(notes) {
    const h = new Float64Array(12); for (const n of notes) h[n.pitch % 12] += Math.min(2, n.end - n.start) + 0.2;
    const corr = (prof, r) => { let mx = 0, my = 0; for (let i = 0; i < 12; i++) { mx += h[(i + r) % 12]; my += prof[i]; } mx /= 12; my /= 12;
      let a = 0, b = 0, c = 0; for (let i = 0; i < 12; i++) { const x = h[(i + r) % 12] - mx, y = prof[i] - my; a += x * y; b += x * x; c += y * y; } return a / Math.sqrt(b * c || 1); };
    let best = { v: -2 };
    for (let r = 0; r < 12; r++) { const a = corr(MAJ, r), b = corr(MIN, r);
      if (a > best.v) best = { v: a, tonic: r, mode: 'major', fifths: FIFTHS_MAJ[r] };
      if (b > best.v) best = { v: b, tonic: r, mode: 'minor', fifths: FIFTHS_MAJ[(r + 3) % 12] }; }
    if (best.fifths === 6 && best.mode === 'minor') best.fifths = -6;  // es-Moll statt dis-Moll (gebräuchlicher)
    return best;
  }
  function speller(fifths) {
    // Stammtöne der Tonart (Quintenzirkel), übrige Töne je nach Vorzeichenrichtung als # oder b
    const STEPS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'], NAT = [0, 2, 4, 5, 7, 9, 11], map = {};
    const order = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
    const alt = {}; for (const s of STEPS) alt[s] = 0;
    if (fifths > 0) for (let i = 0; i < fifths; i++) alt[order[i]] = 1;
    if (fifths < 0) for (let i = 0; i < -fifths; i++) alt[order[6 - i]] = -1;
    for (const s of STEPS) { const pc = (NAT[STEPS.indexOf(s)] + alt[s] + 12) % 12; map[pc] = [s, alt[s]]; }
    const SH = { 1: ['C', 1], 3: ['D', 1], 6: ['F', 1], 8: ['G', 1], 10: ['A', 1], 0: ['C', 0], 2: ['D', 0], 4: ['E', 0], 5: ['F', 0], 7: ['G', 0], 9: ['A', 0], 11: ['B', 0] };
    const FL = { 1: ['D', -1], 3: ['E', -1], 6: ['G', -1], 8: ['A', -1], 10: ['B', -1], 0: ['C', 0], 2: ['D', 0], 4: ['E', 0], 5: ['F', 0], 7: ['G', 0], 9: ['A', 0], 11: ['B', 0] };
    return (p) => { const pc = p % 12, [s, a] = map[pc] || (fifths >= 0 ? SH : FL)[pc];
      const oct = Math.floor((p - a) / 12) - 1; return { step: s, alter: a, octave: oct }; };
  }

  // ---------- 4. Hände ----------
  function splitHands(groups) {
    // Kosten: Abstand zur bisherigen Lage jeder Hand; eine Hand greift höchstens ca. eine Dezime –
    // auch zusammen mit Tönen, die sie noch hält (Melodie hält, Begleitung schlägt an)
    let cR = 67, cL = 50; const held = [[], []];
    for (const g of groups) {
      const q = g[0].q; for (const h of held) for (let i = h.length - 1; i >= 0; i--) if (h[i].qe <= q) h.splice(i, 1);
      const ps = g.map((n) => n.pitch).sort((a, b) => a - b); let bestK = 0, bestC = Infinity;
      const span = (arr) => arr.length ? Math.max(...arr) - Math.min(...arr) : 0;
      for (let k = 0; k <= ps.length; k++) {      // ps[0..k) links, ps[k..) rechts
        const L = ps.slice(0, k), R = ps.slice(k);
        let c = 0; for (const p of L) c += Math.abs(p - cL) + (p >= 67 ? 3 : 0); for (const p of R) c += Math.abs(p - cR) + (p < 53 ? 3 : 0);
        const sL = span([...L, ...(L.length ? held[1].map((n) => n.pitch) : [])]), sR = span([...R, ...(R.length ? held[0].map((n) => n.pitch) : [])]);
        if (sL > 14) c += 30 + 3 * (sL - 14); if (sR > 14) c += 30 + 3 * (sR - 14);
        if (L.length && R.length) c += L[L.length - 1] >= R[0] ? 50 : R[0] - L[L.length - 1] < 5 ? 12 : 0;   // enge Griffe nicht zerreißen
        if (c < bestC) { bestC = c; bestK = k; }
      }
      const split = bestK < ps.length ? ps[bestK] : Infinity;
      for (const n of g) { n.hand = n.pitch >= split ? 0 : 1; held[n.hand].push(n); }
      const r = g.filter((n) => n.hand === 0), l = g.filter((n) => n.hand === 1);
      if (r.length) cR = 0.7 * cR + 0.3 * r.reduce((a, n) => a + n.pitch, 0) / r.length;
      if (l.length) cL = 0.7 * cL + 0.3 * l.reduce((a, n) => a + n.pitch, 0) / l.length;
      cR = Math.max(cR, cL + 7);
    }
  }

  // ---------- Hauptfunktion ----------
  function analyze(notes, opt = {}) {
    notes = notes.filter((n) => n.pitch >= 21 && n.pitch <= 108).map((n) => ({ ...n })).sort((a, b) => a.start - b.start);
    if (!notes.length) return null;
    const len = Math.ceil((notes[notes.length - 1].end + 2) * FPS), oss = onsetStrength(notes, len);
    let tau = opt.bpm ? 6000 / opt.bpm : estimatePeriod(oss);
    let beats = trackBeats(oss, tau);
    if (beats.length < 2) beats = [notes[0].start, notes[0].start + tau / FPS];
    const per = (beats[beats.length - 1] - beats[0]) / Math.max(1, beats.length - 1);
    while (beats[0] > notes[0].start - 0.08) beats.unshift(beats[0] - per);           // vorne/hinten auffüllen
    while (beats[beats.length - 1] < notes[notes.length - 1].end + per) beats.push(beats[beats.length - 1] + per);
    // Taktanfang: Schlag des ersten Tons bestimmen, dann zurück bis zur 1; ein Auftakt wird mit Pausen aufgefüllt
    let first = 0; while (first + 1 < beats.length && beats[first + 1] <= notes[0].start + 0.1) first++;   // letzter Schlag vor (oder auf) der ersten Note
    const m = meter(beats, notes, opt.beats, first, opt.firstBeat);
    const firstBeat = ((first - m.phase) % m.M + m.M) % m.M + 1;
    while (((first - m.phase) % m.M + m.M) % m.M !== 0) first--;
    if (first < 0) { const k = -first; for (let i = 0; i < k; i++) beats.unshift(beats[0] - per); first = 0; }
    beats = beats.slice(first);
    const pos = (t) => {               // Zeit -> Schlagposition (stückweise linear, folgt Tempoänderungen)
      let lo = 0, hi = beats.length - 2; while (lo < hi) { const md = (lo + hi + 1) >> 1; if (beats[md] <= t) lo = md; else hi = md - 1; }
      return lo + (t - beats[lo]) / (beats[lo + 1] - beats[lo]); };
    const Q = 4;                       // Sechzehntel je Schlag
    for (const n of notes) { n.q = Math.max(0, Math.round(pos(n.start) * Q)); n.qe = Math.max(n.q + 1, Math.round(pos(n.end) * Q)); }
    // gleichzeitige Anschläge zu Akkorden, Hände trennen
    const groups = []; for (const n of notes) { const g = groups[groups.length - 1]; if (g && g[0].q === n.q) g.push(n); else groups.push([n]); }
    splitHands(groups);
    const k = key(notes), spell = speller(k.fifths);
    const bar = m.M * Q;
    const bpm = opt.bpm ? Math.round(opt.bpm) : Math.round(60 / per);
    // je Hand: Akkorde mit Länge bis höchstens zum nächsten Anschlag; kleine Lücken schließen (legato)
    const staves = [0, 1].map((h) => {
      const hs = notes.filter((n) => n.hand === h), ch = [];
      for (const n of hs) { const c = ch[ch.length - 1]; if (c && c.q === n.q) { if (!c.ps.includes(n.pitch)) c.ps.push(n.pitch); c.qe = Math.max(c.qe, n.qe); } else ch.push({ q: n.q, qe: n.qe, ps: [n.pitch] }); }
      for (let i = 0; i < ch.length; i++) { const c = ch[i], nx = i + 1 < ch.length ? ch[i + 1].q : Infinity;
        if (c.qe > nx) c.qe = nx;                                                  // nicht über den nächsten Anschlag
        else if (nx - c.qe <= Math.max(1, (c.qe - c.q) / 3)) c.qe = nx;            // kleine Lücke schließen (legato)
        c.ps.sort((a, b) => a - b); }
      return ch;
    });
    // Schlussakkord: Nachklingen nicht über den Taktstrich hinaus notieren
    const lastQ = Math.max(...staves.map((ch) => ch.length ? ch[ch.length - 1].q : 0));
    for (const ch of staves) { const c = ch[ch.length - 1]; if (c && c.q === lastQ) c.qe = Math.min(c.qe, (Math.floor(c.q / bar) + 1) * bar); }
    const nBars = Math.ceil(Math.max(...staves.flatMap((ch) => ch.map((c) => c.qe))) / bar);
    return { beatsPerBar: m.M, firstBeat, bpm, key: k, spell, staves, bar, nBars, Q, beats };
  }

  // ---------- 6. MusicXML ----------
  const DUR = [[16, 'whole', 0], [12, 'half', 1], [8, 'half', 0], [6, 'quarter', 1], [4, 'quarter', 0], [3, 'eighth', 1], [2, 'eighth', 0], [1, '16th', 0]];
  // Länge ab Position im Takt in schreibbare Werte zerlegen (an Schlägen ausgerichtet)
  function pieces(start, len, bar) {
    const out = []; let p = start, L = len;
    while (L > 0) {
      let d = 1;
      for (const [v] of DUR) {
        if (v > L || v > bar) continue;
        const al = v === 12 ? 4 : v === 6 ? 2 : v === 3 ? 1 : Math.min(v, 4);
        if (p % al) continue;
        if (v >= 8 && v < bar && (p % 8) + v > 8 && bar % 8 === 0) continue;   // in 4/4 keine Halbe über die Taktmitte
        d = v; break;
      }
      out.push(d); p += d; L -= d;
    }
    return out;
  }
  const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
  function toMusicXML(A, title) {
    const { staves, bar, nBars, spell, key: k, beatsPerBar, bpm, firstBeat, Q } = A;
    const pick = (firstBeat - 1) * Q;              // Auftakt: erster Takt ist unvollständig (beginnt beim ersten Ton)
    const noteXML = (dur, staff, voice, p, chord, tieStart, tieStop) => {
      const [, type, dot] = DUR.find(([v]) => v === dur);
      let x = '<note>' + (chord ? '<chord/>' : '');
      if (p == null) x += '<rest/>';
      else { const s = spell(p); x += '<pitch><step>' + s.step + '</step>' + (s.alter ? '<alter>' + s.alter + '</alter>' : '') + '<octave>' + s.octave + '</octave></pitch>'; }
      x += '<duration>' + dur + '</duration>' + (tieStop ? '<tie type="stop"/>' : '') + (tieStart ? '<tie type="start"/>' : '');
      x += '<voice>' + voice + '</voice><type>' + type + '</type>' + (dot ? '<dot/>' : '') + '<staff>' + staff + '</staff>';
      if (tieStart || tieStop) x += '<notations>' + (tieStop ? '<tied type="stop"/>' : '') + (tieStart ? '<tied type="start"/>' : '') + '</notations>';
      return x + '</note>';
    };
    // je Takt und Hand: Ereignisse (Akkord oder Pause) mit Start und Länge im Takt
    const measureEvents = (ch, b) => {
      const s0 = b * bar + (b === 0 ? pick : 0), s1 = (b + 1) * bar, ev = []; let cur = s0;
      for (const c of ch) {
        if (c.qe <= s0 || c.q >= s1) continue;
        const a = Math.max(c.q, s0), e = Math.min(c.qe, s1);
        if (a > cur) ev.push({ a: cur, e: a, ps: null });
        if (a < cur) continue;   // überlappt (sollte nicht vorkommen)
        ev.push({ a, e, ps: c.ps, tieIn: c.q < s0, tieOut: c.qe > s1 }); cur = e;
      }
      if (cur < s1) ev.push({ a: cur, e: s1, ps: null, whole: cur === s0 });
      return ev;
    };
    let x = '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">\n';
    x += '<score-partwise version="4.0"><work><work-title>' + esc(title) + '</work-title></work>';
    x += '<identification><creator type="composer">Transkribiert mit Keyfall</creator><encoding><software>Keyfall</software></encoding></identification>';
    x += '<part-list><score-part id="P1"><part-name>Klavier</part-name></score-part></part-list><part id="P1">';
    for (let b = 0; b < nBars; b++) {
      const len = b === 0 ? bar - pick : bar;
      x += '<measure number="' + (pick ? b : b + 1) + '"' + (b === 0 && pick ? ' implicit="yes"' : '') + '>';
      if (b === 0) {
        x += '<attributes><divisions>4</divisions><key><fifths>' + k.fifths + '</fifths><mode>' + k.mode + '</mode></key><time><beats>' + beatsPerBar + '</beats><beat-type>4</beat-type></time><staves>2</staves>';
        x += '<clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>';
        x += '<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>' + bpm + '</per-minute></metronome></direction-type><staff>1</staff><sound tempo="' + bpm + '"/></direction>';
      }
      for (let h = 0; h < 2; h++) {
        if (h === 1) x += '<backup><duration>' + len + '</duration></backup>';
        const staff = h + 1, voice = h ? 5 : 1;
        for (const e of measureEvents(staves[h], b)) {
          if (!e.ps) {
            if (e.whole && len === bar) { x += '<note><rest measure="yes"/><duration>' + bar + '</duration><voice>' + voice + '</voice><staff>' + staff + '</staff></note>'; continue; }
            for (const d of pieces(e.a - b * bar, e.e - e.a, bar)) x += noteXML(d, staff, voice, null);
            continue;
          }
          const ds = pieces(e.a - b * bar, e.e - e.a, bar);
          ds.forEach((d, i) => e.ps.forEach((p, j) => { x += noteXML(d, staff, voice, p, j > 0, i < ds.length - 1 || e.tieOut, i > 0 || e.tieIn); }));
        }
      }
      if (b === nBars - 1) x += '<barline location="right"><bar-style>light-heavy</bar-style></barline>';
      x += '</measure>';
    }
    return x + '</part></score-partwise>\n';
  }

  G.Score = { analyze, toMusicXML, _pieces: pieces };
})(typeof window !== 'undefined' ? window : globalThis);
