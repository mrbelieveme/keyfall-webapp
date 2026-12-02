/* Transkun 2.0 (Yan & Duan, MIT-Lizenz) im Browser.
   Merkmale (6 Fenster, Mel), 16-s-Segmente im 8-s-Raster, Semi-CRF-Viterbi, Anschlag/Feinlage,
   Zusammensetzen der Segmente – 1:1 nach transkun/ModelTransformer.py.
   Die drei Netze (Backbone, Intervall-Scorer, Attribut-MLP) laufen ueber uebergebene run-Funktionen. */
(function (root) {
  const FS = 44100, HOP = 1024, WIN = 4096, NB = WIN / 2 + 1, NM = 229, NW = 6, D = 256;
  const SEG = 705600, STEP = 353280, PAD = 352800, LAST = Math.round(SEG / HOP);   // 16 s, 8 s Raster, 8 s Vorlauf
  const NF = Math.ceil(SEG / HOP) + 1;                       // 691 Frames pro Segment
  const SYM = [-64, -67]; for (let p = 21; p <= 108; p++) SYM.push(p);
  const NS = SYM.length, FD = HOP / FS;

  // ---- Fenster: Hann + 5 gelernte Gauss-Fenster (Parameter aus 2.0.pt) ----
  const SIG = [0.23673050105571747, 0.30765897035598755, 0.6513311266899109, 0.336031436920166, 0.22925055027008057];
  const CEN = [0.3427625298500061, 0.4463801681995392, 0.49210235476493835, 0.5828545093536377, 0.720033586025238];
  const WINS = [Float32Array.from({ length: WIN }, (_, x) => 0.5 - 0.5 * Math.cos(2 * Math.PI * x / WIN))];
  for (let j = 0; j < 5; j++) WINS.push(Float32Array.from({ length: WIN }, (_, x) => Math.exp(-0.5 * ((x - WIN * CEN[j]) / (SIG[j] * WIN / 2)) ** 2)));

  // ---- Mel-Filterbank wie torchaudio.melscale_fbanks (HTK, ohne Normierung), als duenne Baender ----
  const MEL = (() => {
    const h2m = (f) => 2595 * Math.log10(1 + f / 700), m0 = h2m(30), m1 = h2m(8000);
    const fp = Array.from({ length: NM + 2 }, (_, i) => 700 * (10 ** ((m0 + (m1 - m0) * i / (NM + 1)) / 2595) - 1));
    return Array.from({ length: NM }, (_, m) => {
      const w = []; let s = -1;
      for (let k = 0; k < NB; k++) {
        const f = k * (FS / 2) / (NB - 1), v = Math.max(0, Math.min((f - fp[m]) / (fp[m + 1] - fp[m]), (fp[m + 2] - f) / (fp[m + 2] - fp[m + 1])));
        if (v > 0) { if (s < 0) s = k; w[k - s] = v; } else if (s >= 0) break;
      }
      return { s: Math.max(s, 0), w: Float32Array.from(w, (x) => x || 0) };
    });
  })();

  // ---- komplexe Radix-2-FFT (N = 4096), zwei reelle Fenster pro Durchlauf ----
  const LOG = 12, COS = new Float64Array(WIN / 2), SIN = new Float64Array(WIN / 2), REV = new Uint16Array(WIN);
  for (let i = 0; i < WIN / 2; i++) { COS[i] = Math.cos(2 * Math.PI * i / WIN); SIN[i] = -Math.sin(2 * Math.PI * i / WIN); }
  for (let i = 0; i < WIN; i++) { let r = 0; for (let b = 0; b < LOG; b++) r |= ((i >> b) & 1) << (LOG - 1 - b); REV[i] = r; }
  function fft(re, im) {
    for (let i = 0; i < WIN; i++) { const j = REV[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let size = 2; size <= WIN; size <<= 1) {
      const half = size >> 1, step = WIN / size;
      for (let s = 0; s < WIN; s += size) for (let k = 0; k < half; k++) {
        const a = s + k, b = a + half, c = COS[k * step], d = SIN[k * step];
        const tr = re[b] * c - im[b] * d, ti = re[b] * d + im[b] * c;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  }

  // Segment (705600 Samples) -> Merkmale [691, 229, 6]
  function features(seg) {
    const L = (NF - 1) * HOP + WIN, x = new Float32Array(L); x.set(seg, WIN / 2);
    let s = 0, q = 0;                                        // Verstaerkungsnormierung ueber alle Frames
    for (let t = 0; t < NF; t++) for (let i = t * HOP, e = i + WIN; i < e; i++) { s += x[i]; q += x[i] * x[i]; }
    const n = NF * WIN, mean = s / n, sd = Math.sqrt(Math.max(0, (q - s * mean) / (n - 1))) + 1e-8;
    for (let i = 0; i < L; i++) x[i] = (x[i] - mean) / sd;
    const out = new Float32Array(NF * NM * NW), re = new Float64Array(WIN), im = new Float64Array(WIN), P = new Float64Array(NB);
    const EPS = 1e-5, LE = Math.log(EPS);
    for (let t = 0; t < NF; t++) {
      const o = t * HOP;
      for (let w = 0; w < NW; w += 2) {
        const A = WINS[w], B = WINS[w + 1];
        for (let i = 0; i < WIN; i++) { re[i] = x[o + i] * A[i]; im[i] = x[o + i] * B[i]; }
        fft(re, im);
        for (let h = 0; h < 2; h++) {
          for (let k = 0; k < NB; k++) {                     // Spektren der beiden reellen Signale trennen
            const j = (WIN - k) & (WIN - 1), ar = re[k] + (h ? -re[j] : re[j]), ai = im[k] + (h ? im[j] : -im[j]);
            P[k] = (ar * ar + ai * ai) / (4 * WIN);
          }
          const base = t * NM * NW + w + h;
          for (let m = 0; m < NM; m++) {
            const { s: k0, w: f } = MEL[m]; let v = 0;
            for (let j = 0; j < f.length; j++) v += P[k0 + j] * f[j];
            out[base + m * NW] = (Math.log(v + EPS) - LE) / -LE;
          }
        }
      }
    }
    return out;
  }

  // Semi-CRF-Viterbi rueckwaerts (viterbiBackward); S: [begin, end] einer Tonhoehe, d: Einzelframe-Werte
  function viterbi(S, so, d, dof, start) {
    const q = new Float64Array(NF), ptr = new Int32Array(NF);
    q[NF - 1] = Math.max(d[dof + NF - 1], 0);
    for (let t = NF - 2; t >= 0; t--) {
      let best = q[t + 1], sel = -1; const r = so + t * NF;
      for (let e = t + 1; e < NF; e++) { const v = q[e] + S[r + e]; if (v > best) { best = v; sel = e; } }
      q[t] = best + Math.max(d[dof + t], 0); ptr[t] = sel;
    }
    const res = [];
    for (let j = start; j < NF - 1;) {
      if (d[dof + j] > 0) res.push([j, j]);
      const e = ptr[j]; if (e < 0) j++; else { res.push([j, e]); j = e; }
    }
    if (d[dof + NF - 1] > 0) res.push([NF - 1, NF - 1]);
    return res;
  }

  // Erwartungswert der Continuous-Bernoulli-Verteilung (wie torch)
  function cbMean(l) {
    const p = 1 / (1 + Math.exp(-l));
    if (p > 0.499 && p <= 0.501) { const x = p - 0.5; return 0.5 + (1 / 3 + 16 / 45 * x * x) * x; }
    return p / (2 * p - 1) + 1 / (Math.log1p(-p) - Math.log(p));
  }

  // ein Segment: Netze ausfuehren, dekodieren, Attribute schaetzen
  async function segment(seg, startPos, run, P) {
    const ctx = await run.bb(features(seg));                 // [90, 691, 256]
    const iv = [];
    for (let p0 = 0; p0 < NS; p0 += P) {
      const n = Math.min(P, NS - p0), { S, d } = await run.sc(ctx.subarray(p0 * NF * D, (p0 + n) * NF * D), n);
      for (let j = 0; j < n; j++) iv[p0 + j] = viterbi(S, j * NF * NF, d, j * NF, startPos[p0 + j]);
    }
    const N = iv.reduce((a, l) => a + l.length, 0), events = [], lastP = new Array(NS).fill(0);
    if (!N) return { events, lastP };
    const X = new Float32Array(N * 3 * D); let r = 0;
    iv.forEach((l, s) => l.forEach(([a, b]) => {
      const ca = ctx.subarray((s * NF + a) * D, (s * NF + a + 1) * D), cb = ctx.subarray((s * NF + b) * D, (s * NF + b + 1) * D), o = r++ * 3 * D;
      X.set(ca, o); X.set(cb, o + D); for (let i = 0; i < D; i++) X[o + 2 * D + i] = ca[i] * cb[i];
    }));
    const { vel, of } = await run.at(X, N);
    r = 0;
    iv.forEach((l, s) => {
      let lastEnd = 0;
      for (const [a, b] of l) {
        const v = vel.subarray(r * 128, r * 128 + 128); let vm = 0; for (let i = 1; i < 128; i++) if (v[i] > v[vm]) vm = i;
        const o0 = Math.min(0.5, Math.max(-0.5, (cbMean(of[r * 4]) - 0.5) / 0.99)), o1 = Math.min(0.5, Math.max(-0.5, (cbMean(of[r * 4 + 1]) - 0.5) / 0.99));
        const start = Math.max((a + o0) * FD, lastEnd), end = Math.max((b + o1) * FD, start + 1e-8);
        const ev = { pitch: SYM[s], start, end, vel: vm, hasOnset: a > 0 || of[r * 4 + 2] > 0, hasOffset: b < LAST || of[r * 4 + 3] > 0 };
        lastEnd = end; if (ev.hasOffset) lastP[s] = b;
        events.push(ev); r++;
      }
    });
    events.sort((x, y) => x.start - y.start || x.end - y.end || x.pitch - y.pitch);
    return { events, lastP };
  }

  // ganzes Stueck (Mono, 44,1 kHz) -> { notes, pedal }; run = { bb, sc, at }
  async function transcribe(audio, run, onProgress, P = 10) {
    const n = audio.length + 2 * PAD, x = new Float32Array(n); x.set(audio, PAD);
    const nSeg = Math.ceil((PAD + audio.length) / STEP);      // Segmente, die nur Stille enthalten, entfallen
    let startPos = new Array(NS).fill(Math.floor(PAD / HOP));
    const byType = new Map();
    for (let k = 0; k < nSeg; k++) {
      const i = k * STEP, seg = new Float32Array(SEG); seg.set(x.subarray(i, Math.min(i + SEG, n)));
      const { events, lastP } = await segment(seg, startPos, run, P);
      startPos = lastP.map((p) => Math.max(p - STEP / HOP, 0));
      const t0 = i / FS - PAD / FS;
      for (const e of events) {
        e.start = Math.max(e.start + t0, 0); e.end = Math.max(e.end + t0, e.start);
        const l = byType.get(e.pitch) || byType.set(e.pitch, []).get(e.pitch), last = l[l.length - 1];
        if (last && e.start < last.end) {
          if (e.hasOnset) l[l.length - 1] = e; else { last.hasOffset = e.hasOffset; last.end = Math.max(e.end, last.end); }
        } else if (e.hasOnset) l.push(e);
      }
      if (onProgress) await onProgress((k + 1) / nSeg, () => split([...byType.values()].flat().sort((x, y) => x.start - y.start)));
    }
    for (const l of byType.values()) if (l.length) l[l.length - 1].hasOffset = true;
    return split(resolveOverlap([...byType.values()].flat().filter((e) => e.hasOffset)));
  }
  const split = (ev) => ({ notes: ev.filter((e) => e.pitch > 0).map(clean), pedal: ev.filter((e) => e.pitch === -64).map(clean) });
  const clean = ({ pitch, start, end, vel }) => ({ pitch, start, end, vel });

  function resolveOverlap(ev) {
    const cmp = (x, y) => x.start - y.start || x.end - y.end || x.pitch - y.pitch, last = new Map();
    ev.sort(cmp);
    for (const e of ev) { const p = last.get(e.pitch); if (p && p.end > e.start) p.end = e.start; last.set(e.pitch, e); }
    return ev.filter((e) => e.start < e.end).sort(cmp);
  }

  const api = { FS, NF, NM, NW, NS, D, features, viterbi, transcribe };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.TK = api;
})(globalThis);
