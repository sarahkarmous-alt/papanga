/* Runs the study without a server. The app (app.js, same file as the laptop version) calls
   /api/health, /api/score, /api/log ... ; this shim answers those calls inside the browser:
     - speech recognition: Whisper running in the browser (Transformers.js); audio never leaves the computer
     - scoring: scoring.js (exact port of backend/scoring.py)
     - logging: kept in the browser (and autosaved), downloaded by the participant at the end
   Test mode without the model: add ?mock=1 to the address. */
(() => {
  "use strict";
  const params = new URLSearchParams(location.search);
  const MOCK = params.get("mock") === "1";
  const MODEL = params.get("model") === "tiny" ? "Xenova/whisper-tiny.en" : "Xenova/whisper-base.en";
  const LIB = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1";
  const realFetch = window.fetch.bind(window);

  // ---------- log store (same line format as backend/server.py) ----------
  const LOG = {
    pid: null, lines: [],
    key: (pid) => "sra_log_" + pid,
    add(ev) {
      const line = { t_server: Date.now() / 1000, ...ev };
      if (ev.pid !== this.pid) { this.pid = ev.pid; this.lines = this.restore(ev.pid); }
      this.lines.push(line);
      try { localStorage.setItem(this.key(this.pid), JSON.stringify(this.lines)); } catch { /* storage full or blocked */ }
      window.dispatchEvent(new CustomEvent("study-log", { detail: line }));
    },
    restore(pid) { try { return JSON.parse(localStorage.getItem(this.key(pid)) || "[]"); } catch { return []; } },
    text(pid = this.pid) { return (pid === this.pid ? this.lines : this.restore(pid)).map((l) => JSON.stringify(l)).join("\n") + "\n"; },
    pending() {
      const out = [];
      try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith("sra_log_")) out.push(k.slice(8)); } } catch {}
      return out;
    },
    clear(pid) { try { localStorage.removeItem(this.key(pid)); } catch {} },
  };

  // ---------- speech recognition ----------
  const ASR = { name: MOCK ? "mock (browser)" : MODEL.split("/")[1] + " (browser)", ready: false, error: null, progress: 0, pipe: null };
  const files = {};
  ASR.load = (async () => {
    if (MOCK) { ASR.ready = true; ASR.progress = 1; window.dispatchEvent(new Event("asr-ready")); return; }
    try {
      const T = await import(LIB);
      T.env.allowLocalModels = false;
      ASR.pipe = await T.pipeline("automatic-speech-recognition", MODEL, {
        progress_callback: (p) => {
          if (p.status === "progress" && p.total) {
            files[p.file] = [p.loaded, p.total];
            const v = Object.values(files);
            ASR.progress = v.reduce((s, x) => s + x[0], 0) / v.reduce((s, x) => s + x[1], 0);
            window.dispatchEvent(new Event("asr-progress"));
          }
        },
      });
      await ASR.pipe(new Float32Array(16000), { return_timestamps: "word" });   // warm-up
      ASR.ready = true; ASR.progress = 1;
      window.dispatchEvent(new Event("asr-ready"));
    } catch (e) {
      ASR.error = String(e && e.message || e);
      window.dispatchEvent(new Event("asr-error"));
    }
  })();

  function decodeWav(buf) {
    const dv = new DataView(buf);
    let off = 12, sr = 16000, data = null;
    while (off + 8 <= dv.byteLength) {
      const id = String.fromCharCode(dv.getUint8(off), dv.getUint8(off + 1), dv.getUint8(off + 2), dv.getUint8(off + 3));
      const size = dv.getUint32(off + 4, true);
      if (id === "fmt ") sr = dv.getUint32(off + 12, true);
      if (id === "data") { data = new Int16Array(buf.slice(off + 8, off + 8 + size)); break; }
      off += 8 + size + (size % 2);
    }
    const x = new Float32Array(data ? data.length : 0);
    for (let i = 0; i < x.length; i++) x[i] = data[i] / 32768;
    return { x, sr };
  }

  async function recognise(x) {
    const dur = x.length / 16000;
    try {
      const out = await ASR.pipe(x, { return_timestamps: "word", chunk_length_s: 30 });
      const rec = (out.chunks || []).filter((c) => c.text && c.text.trim()).map((c) => ({
        word: c.text, start: c.timestamp[0] ?? 0, end: c.timestamp[1] ?? c.timestamp[0] ?? 0, prob: null }));
      return { rec, dur, engine: ASR.name };
    } catch (e) {   // word timings unavailable on this computer: text only (fluency measures will be approximate)
      const out = await ASR.pipe(x);
      const toks = String(out.text || "").split(/\s+/).filter(Boolean);
      const step = dur / Math.max(toks.length, 1);
      return { rec: toks.map((w, i) => ({ word: " " + w, start: i * step, end: (i + 0.8) * step, prob: null })), dur, engine: ASR.name + ", no timings" };
    }
  }

  // Same behaviour as backend/scoring.py MockScorer, for testing the flow without the model.
  function mockRecognise(x, target) {
    const dur = x.length / 16000;
    if (dur < 2.2) return { rec: [{ word: " next", start: 0.1, end: 0.4, prob: null }], dur: 0.5, engine: "mock" };
    let h = 2166136261;
    for (let i = 0; i < x.length; i += 97) h = Math.imul(h ^ Math.round(x[i] * 32767), 16777619);
    for (const c of target) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
    const rnd = () => ((h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0) / 4294967296);
    const rec = []; let t = 0.3;
    for (const tok of SCORING.normalise(target)) {
      const r = rnd();
      if (r < 0.07) { t += 0.4; continue; }
      const word = r < 0.14 ? (tok.length > 3 ? [...tok].reverse().join("") : tok + "s") : tok;
      const d = 0.12 + 0.05 * tok.length;
      rec.push({ word: " " + word, start: t, end: t + d, prob: null });
      t += d + (rnd() < 0.08 ? 0.6 + rnd() * 0.5 : 0.03 + rnd() * 0.12);
    }
    return { rec, dur: t + 0.3, engine: "mock" };
  }

  // ---------- the fake server ----------
  const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
  window.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.url;
    const path = url.startsWith("/") ? url.split("?")[0] : null;
    if (!path || !path.startsWith("/api/")) return realFetch(input, init);
    if (path === "/api/health") return json({ engine: ASR.ready ? ASR.name : "loading…", keep_audio: false, tts: { engine: "browser", voices: [], loading: false } });
    if (path === "/api/log") { LOG.add(JSON.parse(init.body)); return json({ ok: true }); }
    if (path.startsWith("/api/progress")) return json(init.method === "POST" ? { ok: true } : {});
    if (path === "/api/tts") return json({ detail: "browser voice only" }, 503);
    if (path === "/api/score") {
      const t0 = performance.now();
      const fd = init.body;
      const target = fd.get("target");
      const { x } = decodeWav(await fd.get("audio").arrayBuffer());
      if (!ASR.ready) {
        if (ASR.error) return json({ detail: "speech model failed to load: " + ASR.error }, 503);
        await new Promise((r) => window.addEventListener("asr-ready", r, { once: true }));
      }
      const r = MOCK ? mockRecognise(x, target) : await recognise(x);
      const res = SCORING.align(target, r.rec, r.dur, r.engine);
      return json({ ...res, latency_ms: Math.round(performance.now() - t0) });
    }
    return json({ detail: "not found" }, 404);
  };

  window.STUDY_LOG = LOG;
  window.STUDY_ASR = ASR;
})();
