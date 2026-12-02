/* Erkennungs-Engine. Laeuft als Web Worker, damit die Oberflaeche waehrend der Erkennung
   bedienbar bleibt; falls der Browser keinen Worker erlaubt, laeuft sie im Hauptfenster.
   Nachricht rein: { id, audio }  (Mono, 44,1 kHz)  oder  { cancel: id }
   Nachrichten raus: { id, type: 'load' | 'progress' | 'done' | 'error', ... } */
(function (G) {
  const inWorker = typeof WorkerGlobalScope !== 'undefined';
  if (inWorker) importScripts('ort.wasm.min.js', 'tk.js');
  const base = new URL('./', G.location.href).href;
  // mehrere Kerne nur mit Cross-Origin-Isolation (stellt sw.js her), sonst einer
  ort.env.wasm.numThreads = G.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 4) : 1;
  ort.env.wasm.wasmPaths = base;

  const FILES = ['models/backbone.onnx', 'models/scorer.onnx', 'models/attr.onnx'];
  const cancelled = new Set();
  let sessions = null;
  let queue = Promise.resolve();

  // Modell laden, Fortschritt in Bytes melden
  async function fetchModel(file, report) {
    const r = await fetch(base + file); if (!r.ok) throw new Error(file + ' nicht gefunden');
    const total = +r.headers.get('Content-Length') || 0, rd = r.body.getReader(), parts = []; let got = 0;
    for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); got += value.length; report(file, total ? got / total : 0); }
    return new Uint8Array(await new Blob(parts).arrayBuffer());
  }
  function load(report) {
    return sessions || (sessions = Promise.all(FILES.map(async (f, i) =>
      // Backbone ohne Graph-Optimierung: spart ca. 0,4 GB Arbeitsspeicher bei ~10 % mehr Rechenzeit
      ort.InferenceSession.create(await fetchModel(f, i ? () => {} : report), { graphOptimizationLevel: i ? 'all' : 'disabled' })
    )).catch((e) => { sessions = null; throw e; }));
  }

  const T = (data, dims) => new ort.Tensor('float32', data, dims);
  const runners = ([bb, sc, at]) => ({
    bb: async (f) => (await bb.run({ feats: T(f, [1, TK.NF, TK.NM, TK.NW]) })).ctx.data,
    sc: async (c, n) => { const o = await sc.run({ ctx: T(c, [n, TK.NF, TK.D]) }); return { S: o.S.data, d: o.d.data }; },
    at: async (x, n) => { const o = await at.run({ x: T(x, [n, 3 * TK.D]) }); return { vel: o.vel.data, of: o.of.data }; },
  });

  async function job({ id, audio }, post) {
    const ss = await load((label, x) => post({ id, type: 'load', label, x }));
    const tick = async (x, partial) => {
      await new Promise((r) => setTimeout(r, 0));          // Abbruch-Nachrichten durchlassen
      if (cancelled.has(id)) throw new Error('abgebrochen');
      post({ id, type: 'progress', x, partial: partial && partial() });
    };
    post({ id, type: 'done', result: await TK.transcribe(audio, runners(ss), tick) });
  }
  function handle(msg, post) {
    if (msg.cancel) { cancelled.add(msg.cancel); return; }
    queue = queue.then(() => job(msg, post)).catch((e) => post({ id: msg.id, type: 'error', message: e.message || String(e) }));
  }

  if (inWorker) { G.onmessage = (e) => handle(e.data, (m) => G.postMessage(m)); G.postMessage({ type: 'ready' }); }
  else G.Engine = { handle };
})(globalThis);
