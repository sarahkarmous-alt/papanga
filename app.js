/* Speech Repair Assistant - browser client (laptop microphone only)

   The microphone is the hardware component and does four jobs:
     1. captures speech for scoring,
     2. hands-free turn-taking: voice activity detection (VAD) starts and stops each turn,
     3. voice commands ("help", "listen", "next", "mute", "unmute", "switch") control feedback,
     4. adapts to the speaker: it estimates the speaker's voice pitch range (fundamental frequency),
        filters out sound below that range, only starts a turn on voiced sound in that range, and checks
        every recording's quality (too quiet, too loud, noisy, no voice) to tell the learner how to fix
        the environment.
   Keyboard / on-screen buttons are the backup mode. Every event is logged with its source
   (voice | key | screen) so the report can show how often the microphone drove the interaction.

   Conditions: immediate | delayed | on_demand | none
*/
(() => {
  "use strict";

  const COND = {
    immediate: { label: "Immediate feedback", instr: "After each sentence you will see which words to check." },
    delayed:   { label: "Delayed feedback",   instr: "Speak all sentences first. You will see feedback at the end." },
    on_demand: { label: "Feedback on request", instr: "Feedback is ready after each sentence. Say “help” only if you want to see it." },
    none:      { label: "No feedback",        instr: "Just practise. No feedback will be shown." },
  };
  const FREE_CYCLE = ["immediate", "on_demand", "delayed", "none"];
  // Williams design: balanced for first-order carry-over with 4 conditions.
  const ORDERS = [
    ["immediate", "delayed", "none", "on_demand"],
    ["delayed", "on_demand", "immediate", "none"],
    ["on_demand", "none", "delayed", "immediate"],
    ["none", "immediate", "on_demand", "delayed"],
  ];
  const BLOCK_SETS = ["A", "B", "C", "D"];

  // Voice commands. Whisper usually returns single words like "Help." or "Next!".
  const COMMANDS = {
    HELP:   ["help", "feedback", "show"],
    LISTEN: ["listen", "model", "example"],
    NEXT:   ["next", "skip"],
    MUTE:   ["mute", "moot", "quiet", "silence"],
    UNMUTE: ["unmute", "un-mute"],
    SWITCH: ["switch", "mode"],
  };

  // VAD parameters (tune in the pilot).
  const VAD = { startMs: 120, endMs: 1100, maxMs: 15000, minMs: 200, prerollMs: 400, marginDb: 12, unvoicedStartMs: 600 };
  // Recording quality thresholds (tune in the pilot).
  const QUAL = { clipFrac: 0.002, quietDb: -48, minSnrDb: 10, minVoicedFrac: 0.2, noisyFloorDb: -50, waitS: 30 };
  const TARGET_SR = 16000;

  const $ = (id) => document.getElementById(id);
  const S = {
    pid: "P01", type: "free", turnMode: "handsfree", order: [], blockIdx: -1, cond: "immediate",
    items: [], itemIdx: 0, isExtra: false, muted: false,
    attempts: {}, pending: [], last: null,
    busy: false, playing: false, checking: false,
    mot: false, lesson: null, sessionBest: {}, freeCond: "immediate",
    profile: null, f0hist: [], tts: { natural: false, engine: "browser", voices: [] },
    itemShownAt: 0, tipShownFor: null, lastTipAt: 0,
    // "Model in my voice" (golden speaker), optional and consent-based
    voice: { on: false, clips: [], secs: 0, enrolling: false, enrolled: false, ready: new Set(), timer: null },
  };
  // Separate optional service (backend/voice_service.py). Change the port here if needed.
  const VOICE_URL = `${location.protocol}//${location.hostname}:8001`;
  const VOICE_MIN_S = 6;     // seconds of clear speech needed before cloning
  const VOICE_MIN_ACC = 0.5; // only use attempts where at least half the words were clear
  const M = {   // microphone engine
    ctx: null, proc: null, stream: null, src: null, hp: null, lp: null, sr: 48000, ready: false,
    db: -100, floorDb: -60, thrDb: -45, calibrating: null,
    ring: [], ringMax: 0, rec: null, recSource: null, recStart: 0,
    aboveMs: 0, belowMs: 0, onsetVoiced: 0, f0: 0,
    cap: null, idle: [], lastSoundAt: 0,
  };

  // ---------- logging ----------
  function log(event, data = {}) {
    const body = {
      pid: S.pid, event, t_client: Date.now() / 1000,
      data: { cond: S.cond, block: S.blockIdx, muted: S.muted, item: currentItem()?.id, extra: S.isExtra,
              turn_mode: S.turnMode, lesson: S.lesson?.key, ...data },
    };
    fetch("/api/log", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      .catch(() => console.warn("log failed", body));
  }

  // ---------- microphone engine ----------
  // Graph: mic -> high-pass (below the speaker's voice range) -> low-pass (anti-alias for 16 kHz) -> processor
  async function initMic(deviceId = $("micSelect").value) {
    if (M.ready && M.deviceId === deviceId) return true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { deviceId: deviceId ? { exact: deviceId } : undefined,
                 echoCancellation: true, noiseSuppression: true, autoGainControl: false, channelCount: 1 },
      });
      if (M.stream) M.stream.getTracks().forEach((t) => t.stop());
      if (M.src) M.src.disconnect();
      M.ctx = M.ctx || new AudioContext();
      M.sr = M.ctx.sampleRate;
      M.stream = stream; M.deviceId = deviceId;
      M.src = M.ctx.createMediaStreamSource(stream);
      if (!M.proc) {
        M.hp = M.ctx.createBiquadFilter(); M.hp.type = "highpass"; M.hp.frequency.value = 70;
        M.lp = M.ctx.createBiquadFilter(); M.lp.type = "lowpass"; M.lp.frequency.value = 7000;
        M.proc = M.ctx.createScriptProcessor(2048, 1, 1);
        M.ringMax = Math.ceil((VAD.prerollMs / 1000) * M.sr / 2048);
        M.proc.onaudioprocess = onAudio;
        M.hp.connect(M.lp).connect(M.proc);
        M.proc.connect(M.ctx.destination);   // required for processing; output stays silent
      }
      M.src.connect(M.hp);
      M.ready = true;
      $("micState").textContent = "Mic: on";
      listMics();
      return true;
    } catch (e) {
      $("micState").textContent = "Mic: blocked";
      $("calibStatus").textContent = "Microphone permission is needed (or the chosen microphone is unavailable). Allow it in the browser and try again.";
      return false;
    }
  }

  async function listMics() {
    const sel = $("micSelect"), cur = sel.value;
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput");
    sel.innerHTML = `<option value="">Default microphone</option>` +
      devs.filter((d) => d.deviceId && d.deviceId !== "default")
        .map((d, i) => `<option value="${esc(d.deviceId)}">${esc(d.label || "Microphone " + (i + 1))}</option>`).join("");
    sel.value = cur;
  }

  // Fundamental frequency (voice pitch) by normalised autocorrelation; 0 = unvoiced.
  function pitchOf(frame, sr) {
    const step = Math.max(1, Math.round(sr / 8000)), fs = sr / step;
    const n = Math.floor(frame.length / step), x = new Float32Array(n);
    let mean = 0;
    for (let i = 0; i < n; i++) { let s = 0; for (let j = 0; j < step; j++) s += frame[i * step + j]; x[i] = s / step; mean += x[i]; }
    mean /= n;
    for (let i = 0; i < n; i++) x[i] -= mean;
    const minLag = Math.floor(fs / 400), maxLag = Math.min(Math.floor(fs / 55), n - 2);
    const r = new Float32Array(maxLag + 2);
    let best = 0;
    for (let lag = minLag; lag <= maxLag + 1; lag++) {
      let s = 0, e1 = 0, e2 = 0;
      for (let i = 0; i + lag < n; i++) { s += x[i] * x[i + lag]; e1 += x[i] * x[i]; e2 += x[i + lag] * x[i + lag]; }
      r[lag] = s / Math.sqrt(e1 * e2 + 1e-12);
      if (lag <= maxLag && r[lag] > best) best = r[lag];
    }
    if (best < 0.55) return 0;
    // First strong peak (avoids picking a multiple of the true period = octave error)
    for (let lag = minLag + 1; lag <= maxLag; lag++) {
      if (r[lag] >= 0.9 * best && r[lag] >= r[lag - 1] && r[lag] >= r[lag + 1]) return fs / lag;
    }
    return 0;
  }
  function inVoiceBand(f0) {
    if (!f0) return false;
    return S.profile ? f0 >= S.profile.lo && f0 <= S.profile.hi : f0 >= 60 && f0 <= 400;
  }

  function onAudio(ev) {
    const input = ev.inputBuffer.getChannelData(0);
    ev.outputBuffer.getChannelData(0).fill(0);
    const frame = new Float32Array(input);
    let sum = 0, clip = 0;
    for (let i = 0; i < frame.length; i++) { sum += frame[i] * frame[i]; if (Math.abs(frame[i]) > 0.985) clip++; }
    M.db = 10 * Math.log10(sum / frame.length + 1e-10);
    const frameMs = (frame.length / M.sr) * 1000;
    drawMeter();

    if (M.calibrating) { M.calibrating.push(M.db); return; }
    const loud = M.db > M.thrDb;
    M.f0 = loud ? pitchOf(frame, M.sr) : 0;
    const voiced = inVoiceBand(M.f0);
    if (loud) M.lastSoundAt = performance.now();

    M.ring.push(frame);
    if (M.ring.length > M.ringMax) M.ring.shift();
    if (M.rec) {
      M.rec.push(frame);
      const c = M.cap;
      c.n++; c.samples += frame.length; c.clip += clip;
      if (loud) { c.loudN++; c.dbs.push(M.db); if (voiced) { c.voicedN++; c.f0s.push(M.f0); } }
    } else if (!S.playing && !S.busy) {
      M.idle.push(M.db);                  // background level between turns (environment monitor)
      if (M.idle.length > 150) M.idle.shift();
    }

    // Hands-free voice activity detection, tuned to the speaker's pitch range
    if (!vadArmed() && !M.rec) { M.aboveMs = 0; M.onsetVoiced = 0; return; }
    if (!M.rec) {
      M.aboveMs = loud ? M.aboveMs + frameMs : 0;
      M.onsetVoiced = loud ? M.onsetVoiced + (voiced ? 1 : 0) : 0;
      if (M.aboveMs >= VAD.startMs && (M.onsetVoiced > 0 || M.aboveMs >= VAD.unvoicedStartMs)) {
        startCapture(S.checking ? "check" : "voice");
      }
    } else if (M.recSource === "voice" || M.recSource === "check") {
      M.belowMs = loud ? 0 : M.belowMs + frameMs;
      const dur = performance.now() - M.recStart;
      if (M.belowMs >= VAD.endMs || dur > (S.checking ? 8000 : VAD.maxMs)) endCapture();
    } else if (M.recSource === "screen" && performance.now() - M.recStart > VAD.maxMs) {
      endCapture();
    }
  }

  function vadArmed() {
    if (!M.ready || S.busy || S.playing) return false;
    if (S.checking) return true;
    return S.turnMode === "handsfree" && !$("practice").classList.contains("hidden");
  }

  function drawMeter() {
    const pct = (db) => Math.max(0, Math.min(100, ((db + 80) / 70) * 100));
    $("meterFill").style.width = pct(M.db) + "%";
    $("meterThr").style.left = pct(M.thrDb) + "%";
  }

  async function measureFloor(ms = 2000) {
    M.calibrating = [];
    await wait(ms);
    const vals = M.calibrating.sort((a, b) => a - b);
    M.calibrating = null;
    M.floorDb = vals[Math.floor(vals.length * 0.5)] ?? -60;
    M.thrDb = Math.min(Math.max(M.floorDb + VAD.marginDb, -55), -20);
    M.idle = [];
    return { floor: M.floorDb, thr: M.thrDb, silent: (vals[vals.length - 1] ?? -100) < -95 };
  }

  async function calibrate() {
    if (!(await initMic())) return;
    await M.ctx.resume();
    $("calibStatus").textContent = "Listening to the room… please stay quiet.";
    const r = await measureFloor();
    const noisy = M.floorDb > -40;
    $("calibStatus").textContent = r.silent
      ? "The microphone sends no sound at all. Check it is not muted, or choose another microphone above."
      : `Room noise ${M.floorDb.toFixed(0)} dB, speech threshold ${M.thrDb.toFixed(0)} dB. ` +
        (noisy ? "The room is noisy: move somewhere quieter, or use push-to-talk." : "The room is quiet enough. Now do the voice check.");
    $("btnVoiceCheck").disabled = r.silent;
    $("btnStart").disabled = r.silent;
    log("mic_calibrated", { floor_db: +M.floorDb.toFixed(1), thr_db: +M.thrDb.toFixed(1), sr: M.sr, noisy, silent: r.silent });
  }

  // ---------- voice check: measures loudness, clarity and pitch range, then adapts ----------
  const CHECK_SENTENCE = "Hello, I am ready to practise English today.";
  async function voiceCheck() {
    if (!(await initMic())) return;
    await M.ctx.resume();
    S.checking = true;
    const box = $("voiceCheckResult");
    box.classList.remove("hidden");
    box.innerHTML = `<div class="check-row">${mascotImg("listen", "sm")}<div><b>Please say:</b>
      <p class="target" style="font-size:1.3rem;margin:6px 0">“${CHECK_SENTENCE}”</p>
      <p class="muted small">Speak as you normally would. I'm listening…</p></div></div>`;
    $("btnVoiceCheck").disabled = true;
    // give up after 10 s without speech
    setTimeout(() => { if (S.checking && !M.rec) { S.checking = false; $("btnVoiceCheck").disabled = false;
      box.innerHTML = envHtml("silent_check"); } }, 10000);
  }

  function finishVoiceCheck(cap, ms) {
    S.checking = false;
    $("btnVoiceCheck").disabled = false;
    const q = assess(cap, ms);
    const f0s = cap.f0s;
    if (f0s.length >= 8) applyProfile(f0s, "check");
    const p = S.profile;
    const level = q.speechDb, snr = q.snr;
    const bar = (v, lo, hi) => Math.round(100 * Math.max(0, Math.min(1, (v - lo) / (hi - lo))));
    const tag = (ok, warn) => ok ? `<span class="ok-tag">good</span>` : warn ? `<span class="warn-tag">OK</span>` : `<span class="bad-tag">fix</span>`;
    $("voiceCheckResult").innerHTML = `
      <div class="check-row">${mascotImg(q.issues.length ? "tip" : "happy", "sm")}<div style="flex:1">
      <h3 style="margin-top:0">${q.issues.length ? "Almost ready: one thing to fix" : "Your voice comes through clearly!"}</h3>
      <div class="metric"><span>Loudness</span><div class="mbar"><div style="width:${bar(level, -60, -10)}%"></div></div>${tag(level > -40 && !q.issues.includes("too_loud"), level > QUAL.quietDb)}</div>
      <div class="metric"><span>Clarity (voice vs. room)</span><div class="mbar"><div style="width:${bar(snr, 0, 35)}%"></div></div>${tag(snr >= 20, snr >= QUAL.minSnrDb)}</div>
      <div class="metric"><span>Voice pitch</span><b>${p ? `${p.range} range, about ${p.f0} Hz` : "not measured, please try again"}</b></div>
      ${p ? `<p class="small muted">Adapted to your voice: sounds below ${Math.round(M.hp.frequency.value)} Hz are filtered out, and turns
        start only on voice in the ${Math.round(p.lo)}–${Math.round(p.hi)} Hz range. Model voice (Auto): ${voiceLabel(autoVoice())}.</p>` : ""}
      ${q.issues.map((i) => `<p class="advice">💡 ${ENV[i].text}</p>`).join("")}
      </div></div>`;
    log("voice_check", { ms: Math.round(ms), speech_db: +level.toFixed(1), snr_db: +snr.toFixed(1), clip_frac: +q.clipFrac.toFixed(4),
                         voiced_frac: +q.voicedFrac.toFixed(2), f0: p?.f0 ?? null, range: p?.range ?? null, issues: q.issues });
  }

  // Lower vs. higher voice range. We do not label gender: pitch varies a lot within any group.
  function applyProfile(f0s, source) {
    const sorted = [...f0s].sort((a, b) => a - b);
    const med = sorted[Math.floor(sorted.length / 2)];
    const range = med < 165 ? "lower" : "higher";
    S.profile = { f0: Math.round(med), range, lo: Math.max(55, med * 0.55), hi: Math.min(450, med * 2.1) };
    if (M.hp) M.hp.frequency.value = Math.round(Math.min(140, Math.max(50, S.profile.lo * 0.9)));
    log("voice_profile", { source, f0: S.profile.f0, range, hp_hz: Math.round(M.hp?.frequency.value || 0) });
  }

  // ---------- capture ----------
  function startCapture(source) {
    if (M.rec || S.busy) return;
    const auto = source === "voice" || source === "check";
    M.rec = auto ? [...M.ring] : [];   // pre-roll keeps the first word intact
    M.cap = { n: 0, samples: 0, clip: 0, loudN: 0, voicedN: 0, dbs: [], f0s: [] };
    M.recSource = source; M.recStart = performance.now(); M.belowMs = 0;
    if (source !== "check") {
      setTurn(source === "screen" ? "● Recording… press “Stop recording” when you finish." : "● Listening to you…", true);
      setMascot("listen"); hideEnv();
    }
    log("speech_start", { source });
  }

  let stopSource = null;   // who ended the turn: null = automatic (silence), "screen" / "key" = Stop button / R key
  function endCapture() {
    if (!M.rec) return;
    const frames = M.rec, source = M.recSource, cap = M.cap;
    const total = performance.now() - M.recStart;
    const auto = source === "voice" || source === "check";
    const ms = auto ? total - M.belowMs + VAD.startMs : total;   // speech time incl. onset, without end silence
    M.rec = null; M.aboveMs = 0; M.onsetVoiced = 0;
    log("speech_end", { source, ms: Math.round(ms), stopped_by: stopSource });
    stopSource = null;
    updateRecBtn();
    if (source === "check") { finishVoiceCheck(cap, ms); return; }
    if (ms < VAD.minMs) { setTurn(readyText()); setMascot("wave"); return; }   // ignore clicks and coughs
    beep(440, 80);
    handleUtterance(encodeWav(frames, M.sr), ms, source, assess(cap, ms));
  }

  // Recording quality: is the voice loud enough, not distorted, clearly above the room noise, and voiced?
  function assess(c, ms) {
    const dbs = [...c.dbs].sort((a, b) => a - b);
    const speechDb = dbs.length ? dbs[Math.floor(dbs.length / 2)] : M.db;
    const snr = speechDb - M.floorDb;
    const clipFrac = c.clip / Math.max(c.samples, 1);
    const voicedFrac = c.voicedN / Math.max(c.loudN, 1);
    const issues = [];
    if (clipFrac > QUAL.clipFrac) issues.push("too_loud");
    if (speechDb < QUAL.quietDb) issues.push("quiet");
    else if (snr < QUAL.minSnrDb) issues.push(M.floorDb > QUAL.noisyFloorDb ? "noisy" : "quiet");
    if (voicedFrac < QUAL.minVoicedFrac && ms > 500 && !issues.length) issues.push("not_voice");
    return { speechDb, snr, clipFrac, voicedFrac, issues, f0s: c.f0s };
  }

  function encodeWav(frames, sr) {
    const total = frames.reduce((n, f) => n + f.length, 0);
    const all = new Float32Array(total);
    let o = 0;
    for (const f of frames) { all.set(f, o); o += f.length; }
    const ratio = sr / TARGET_SR;
    const n = Math.floor(total / ratio);
    const pcm = new Int16Array(n);
    for (let i = 0; i < n; i++) {   // averaging downsample (input is already low-passed at 7 kHz)
      const a = Math.floor(i * ratio), b = Math.min(Math.floor((i + 1) * ratio), total);
      let s = 0;
      for (let j = a; j < b; j++) s += all[j];
      const v = Math.max(-1, Math.min(1, s / Math.max(b - a, 1)));
      pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
    }
    const buf = new ArrayBuffer(44 + pcm.length * 2);
    const dv = new DataView(buf);
    const str = (off, s) => [...s].forEach((c, i) => dv.setUint8(off + i, c.charCodeAt(0)));
    str(0, "RIFF"); dv.setUint32(4, 36 + pcm.length * 2, true); str(8, "WAVE");
    str(12, "fmt "); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, TARGET_SR, true); dv.setUint32(28, TARGET_SR * 2, true);
    dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
    str(36, "data"); dv.setUint32(40, pcm.length * 2, true);
    new Int16Array(buf, 44).set(pcm);
    return new Blob([buf], { type: "audio/wav" });
  }

  // ---------- environment prompts (Papağan explains how to get a clearer recording) ----------
  const ENV = {
    too_loud: { text: "Your voice is so loud that it distorts. Move back a little from the microphone, or speak a bit softer." },
    quiet: { text: "I can only just hear you. Speak a little louder, or move closer to the microphone." },
    noisy: { text: "There is a lot of background noise. Find a quieter spot, close the window, or turn off music or fans.", recheck: true },
    not_voice: { text: "That sounded like noise rather than a voice. Try again when it is quiet around you.", recheck: true },
    unheard: { text: "I couldn't make out any words. Check that the right microphone is selected and speak towards it." },
    silent_mic: { text: "I can't hear anything at all. Is your microphone muted, or is a different microphone selected?" },
    silent_check: { text: "I didn't hear anything. Check that your microphone is on and selected, then press “Voice check” again." },
    waiting: { text: "I'm ready when you are! Read the sentence aloud. If you are already speaking, I can't hear you: check your microphone.", ptt: true },
    floor_up: { text: "The room got noisier, so I adjusted how I listen. If it keeps happening, move somewhere quieter.", recheck: true },
  };
  function envHtml(code, notCounted = false) {
    const e = ENV[code];
    return `<div class="env-inner">${mascotImg("tip", "xs")}<div><p>${e.text}</p>
      ${notCounted ? `<p class="small muted">This try did not count towards your score.</p>` : ""}
      <div class="row tight">${e.recheck ? `<button data-env="recheck">Re-check the room</button>` : ""}
      ${e.ptt && S.turnMode === "handsfree" ? `<button data-env="ptt">Use push-to-talk instead</button>` : ""}
      <button data-env="close">OK</button></div></div></div>`;
  }
  function showEnv(code, notCounted = false) {
    const box = $("envTip");
    box.innerHTML = envHtml(code, notCounted);
    box.classList.remove("hidden");
    S.lastTipAt = performance.now();
    if (S.mot) setMascot("tip");
    box.querySelectorAll("[data-env]").forEach((b) => b.addEventListener("click", async () => {
      const a = b.dataset.env;
      log("env_action", { act: a, code });
      if (a === "recheck") { hideEnv(); setTurn("Checking the room… please stay quiet."); S.busy = true;
        await measureFloor(); S.busy = false; setTurn(readyText()); status(`Room re-checked: noise ${M.floorDb.toFixed(0)} dB.`); }
      else if (a === "ptt") { S.turnMode = "ptt"; hideEnv(); setTurn(readyText()); }
      else hideEnv();
    }));
    log("env_prompt", { code, not_counted: notCounted });
  }
  function hideEnv() { $("envTip").classList.add("hidden"); }

  // Runs once a second: follows the room noise and notices when the learner is not being heard.
  setInterval(() => {
    if (!M.ready || $("practice").classList.contains("hidden") || M.rec || S.busy || S.playing || M.calibrating) return;
    const now = performance.now();
    if (M.idle.length >= 100) {
      const v = [...M.idle].sort((a, b) => a - b);
      const p30 = v[Math.floor(v.length * 0.3)], max = v[v.length - 1];
      if (max < -95) { if (now - S.lastTipAt > 20000) showEnv("silent_mic"); return; }
      if (p30 > M.floorDb + 8) {          // the room got noisier: raise the threshold, tell the learner
        M.floorDb = p30; M.thrDb = Math.min(Math.max(M.floorDb + VAD.marginDb, -55), -20); M.idle = [];
        log("floor_adapted", { floor_db: +M.floorDb.toFixed(1), dir: "up" });
        if (now - S.lastTipAt > 20000) showEnv("floor_up");
      } else if (p30 < M.floorDb - 8) {   // quieter again: lower it silently
        M.floorDb = p30; M.thrDb = Math.min(Math.max(M.floorDb + VAD.marginDb, -55), -20); M.idle = [];
        log("floor_adapted", { floor_db: +M.floorDb.toFixed(1), dir: "down" });
      }
    }
    if (S.turnMode === "handsfree" && S.tipShownFor !== currentItem()?.id && !S.last &&
        now - S.itemShownAt > QUAL.waitS * 1000 && now - M.lastSoundAt > QUAL.waitS * 1000) {
      S.tipShownFor = currentItem()?.id;
      showEnv("waiting");
    }
  }, 1000);

  // ---------- utterance handling: command or sentence attempt? ----------
  async function handleUtterance(blob, ms, source, q) {
    const it = currentItem();
    const list = (S.attempts[it.id] = S.attempts[it.id] || []);
    const fd = new FormData();
    fd.append("audio", blob, "rec.wav");
    fd.append("target", it.text);
    fd.append("pid", S.pid);
    fd.append("trial", `${it.id}_${list.length + 1}`);
    S.busy = true; setTurn("… analysing");
    let result;
    try {
      const r = await fetch("/api/score", { method: "POST", body: fd });
      if (!r.ok) throw new Error(await r.text());
      result = await r.json();
    } catch (e) {
      S.busy = false; setTurn(readyText()); setMascot("wave");
      status("Could not analyse the recording (" + e.message + "). Please try again.");
      log("score_error", { msg: String(e.message).slice(0, 200) });
      return;
    }
    S.busy = false;

    // A short utterance that does not match the sentence is treated as a possible command.
    const heard = normalise(result.transcript);
    if (heard.length <= 3 && result.accuracy < 0.5) {
      const cmd = matchCommand(heard);
      log(cmd ? "voice_command" : "voice_unrecognised", { heard: heard.join(" "), cmd, ms: Math.round(ms) });
      if (cmd) { status(`Heard “${heard.join(" ")}”.`); execute(cmd, "voice"); }
      else if (!heard.length && ms > 800) showEnv(q.issues[0] || "unheard", true);
      else status(`Heard “${heard.join(" ") || "…"}”. Say the whole sentence, or a command like “help” or “next”.`);
      setTurn(readyText()); setMascot("wave");
      return;
    }
    recordAttempt(result, blob, list, source, q);
  }

  function normalise(t) { return (t || "").toLowerCase().replace(/[^a-z' -]/g, " ").split(/\s+/).filter(Boolean); }
  function matchCommand(words) {
    const joined = words.join(" ");
    if (/\bun-?mute\b|feedback on/.test(joined)) return "UNMUTE";
    for (const [cmd, keys] of Object.entries(COMMANDS)) {
      if (words.some((w) => keys.includes(w))) return cmd;
    }
    return null;
  }

  function recordAttempt(result, blob, list, source, q) {
    const prev = list[list.length - 1];
    const counted = !q.issues.length;
    const rec = { result, url: URL.createObjectURL(blob), shown: false, attempt: list.length + 1, counted, quality: q };
    list.push(rec);
    S.last = rec;
    // Repair uptake: did a retry fix words that were flagged AND shown last time?
    let repair = null;
    if (prev && prev.shown && prev.result.flagged.length) {
      const now = new Set(result.flagged);
      repair = { prev_flagged: prev.result.flagged.length, fixed: prev.result.flagged.filter((w) => !now.has(w)).length };
    }
    const it = currentItem();
    // Learn the speaker's pitch range from clear attempts too (if the voice check was skipped)
    if (counted && q.f0s.length) {
      S.f0hist.push(...q.f0s); if (S.f0hist.length > 400) S.f0hist.splice(0, S.f0hist.length - 400);
      if (!S.profile && S.f0hist.length >= 30) applyProfile(S.f0hist, "attempts");
    }
    // Motivation: effort XP now; the score is kept and revealed with the feedback
    if (S.mot) {
      rec.mot = MOT.attempt(it.id, result, { counted });
      if (counted) {
        const sc = rec.mot.score;
        if (S.lesson) S.lesson.runBest[it.id] = Math.max(S.lesson.runBest[it.id] ?? 0, sc);
        S.sessionBest[it.id] = Math.max(S.sessionBest[it.id] ?? 0, sc);
        const effortBadges = rec.mot.badges.filter((b) => !["perfect", "comeback"].includes(b));
        rec.pendingBadges = rec.mot.badges.filter((b) => ["perfect", "comeback"].includes(b));
        if (S.lesson) S.lesson.badges.push(...rec.mot.badges);
        MOT.toast(`<b>+${rec.mot.xp} XP</b> for practising${rec.mot.levelUp ? " · 🎉 Level up!" : ""}`);
        effortBadges.forEach((b) => setTimeout(() => MOT.toast(`New badge: ${MOT.badgeChip(b)}`, 2600), 900));
        if (rec.mot.levelUp) MOT.confetti(1800);
        renderHud();
      }
    }
    log("scored", {
      source, attempt: rec.attempt, accuracy: result.accuracy, flagged: result.flagged, n_words: result.words.length,
      words: result.words.map((w) => w.target),
      flag_idx: result.words.map((w, i) => (w.status !== "ok" ? i : -1)).filter((i) => i >= 0),
      trial: `${it.id}_${rec.attempt}`,
      target: it.text, transcript: result.transcript, ...(result.fluency || {}),
      wpm: result.speech_rate_wpm, pauses: result.long_pauses, dur: result.duration_s,
      engine: result.engine, latency_ms: result.latency_ms, repair,
      counted, quality: q.issues, speech_db: +q.speechDb.toFixed(1), snr_db: +q.snr.toFixed(1), f0: S.profile?.f0 ?? null,
      score: rec.mot?.score ?? null,
    });
    if (!counted) showEnv(q.issues[0], S.mot);
    voiceCollect(blob, result);
    deliver(rec);
  }

  function deliver(rec) {
    const eff = effectiveCond();
    if (eff === "immediate") {
      showFeedback(rec, "immediate");
    } else if (eff === "delayed") {
      S.pending.push({ item: currentItem(), rec });
      status("Saved. You will see feedback at the end. Say “next”, or say the sentence again.");
      setMascot("wave");
    } else if (eff === "on_demand") {
      chime();   // same neutral sound whether or not there are issues
      status("Feedback is ready. Say “help” if you want to see it, or “next” to move on.");
      setMascot("wave");
    } else {
      status("Recorded. Say “next”, or say the sentence again.");
      setMascot("wave");
    }
    setTurn(readyText());
  }

  // ---------- commands (voice, keyboard, screen all go through here) ----------
  function execute(cmd, source) {
    if ($("practice").classList.contains("hidden")) return;
    if (cmd === "HELP") help(source);
    else if (cmd === "LISTEN") { log("listen_model", { source }); speak(currentItem().text, 0.95); }
    else if (cmd === "NEXT") next(source);
    else if (cmd === "MUTE") setMuted(true, source);
    else if (cmd === "UNMUTE") setMuted(false, source);
    else if (cmd === "SWITCH") switchMode(source);
  }

  function help(source) {
    const eff = effectiveCond();
    if (eff === "on_demand" && S.last && !S.last.shown) {
      log("help_reveal", { source, attempt: S.last.attempt });
      showFeedback(S.last, "on_demand");
    } else {
      log("help_pressed_no_effect", { source });   // wanting help where none is offered is a finding too
      status(eff === "none" ? "Feedback is off right now."
        : eff === "delayed" ? "Feedback comes at the end."
        : S.last ? "Feedback is already shown." : "Say the sentence first.");
    }
  }

  function setMuted(on, source) {
    if (S.muted === on) return;
    S.muted = on;
    log(on ? "mute_on" : "mute_off", { source });
    renderMode();
    status(on ? "Feedback is off. Say “unmute” to turn it back on." : "Feedback is on again.");
  }

  function switchMode(source) {
    if (S.type !== "free") { status("The mode is fixed in this block."); return; }
    S.cond = FREE_CYCLE[(FREE_CYCLE.indexOf(S.cond) + 1) % FREE_CYCLE.length];
    log("mode_switch", { source, to: S.cond });
    if (S.mot) MOT.modeUsed(S.cond).forEach((b) => MOT.toast(`New badge: ${MOT.badgeChip(b)}`, 2600));
    renderMode();
    status("Mode: " + COND[S.cond].label);
  }

  // ---------- session flow ----------
  function orderFor(pid) {
    const n = parseInt((pid.match(/\d+/) || ["1"])[0], 10);
    return ORDERS[(Math.max(n, 1) - 1) % ORDERS.length];
  }
  function currentItem() { return S.items[S.itemIdx]; }
  function effectiveCond() { return S.muted ? "none" : S.cond; }
  const ALL_ITEMS = () => [...PROMPTS.warmup, ...PROMPTS.A, ...PROMPTS.B, ...PROMPTS.C, ...PROMPTS.D, ...PROMPTS.extra];

  async function start() {
    S.pid = $("pid").value.trim() || "P01";
    if (!/^[A-Za-z0-9_-]{1,16}$/.test(S.pid)) { alert("Use a short code like P07, not a name."); return; }
    if (!(await initMic())) return;
    await M.ctx.resume();
    S.type = $("sessionType").value;
    S.turnMode = $("turnMode").value;
    S.order = orderFor(S.pid);
    S.mot = $("motivationOn").checked;
    S.voice.on = $("voiceConsent").checked && (await voiceAvailable());
    if (S.mot) { await MOT.load(S.pid); renderHud(); $("hud").classList.remove("hidden"); }
    log("session_start", { type: S.type, order: S.order, ua: navigator.userAgent,
                           floor_db: +M.floorDb.toFixed(1), thr_db: +M.thrDb.toFixed(1),
                           voice_consent: $("voiceConsent").checked, voice_on: S.voice.on, motivation: S.mot,
                           f0: S.profile?.f0 ?? null, range: S.profile?.range ?? null, tts: S.tts.engine,
                           model_voice: $("voiceSelect").value, mic: $("micSelect").selectedOptions[0]?.text });
    $("setup").classList.add("hidden");
    S.cond = "immediate";   // warm-up (and free practice) start with immediate feedback
    if (S.type === "free") { showHome(); return; }
    $("backgroundForm").innerHTML = Q.html.background() + `<button class="primary" type="submit">Continue to warm-up</button>`;
    $("background").classList.remove("hidden");
  }

  function submitBackground(e) {
    e.preventDefault();
    log("background", Object.fromEntries(new FormData($("backgroundForm")).entries()));
    $("background").classList.add("hidden");
    startBlock(-1, PROMPTS.warmup);
  }

  function startBlock(idx, items, isExtra = false) {
    S.blockIdx = idx; S.items = items; S.itemIdx = 0; S.pending = []; S.isExtra = isExtra;
    if (!isExtra) S.muted = false;
    if (S.type === "study" && idx >= 0) S.cond = S.order[idx];
    $("practice").classList.remove("hidden");
    window.scrollTo(0, 0);
    log("block_start", { set: S.lesson ? S.lesson.key : idx >= 0 ? BLOCK_SETS[idx] : (isExtra ? "extra" : "warmup") });
    showItem();
  }

  function showItem() {
    const it = currentItem();
    S.last = null;
    $("target").textContent = it.text;
    $("blockLabel").textContent = S.lesson ? S.lesson.title
      : S.isExtra ? "Optional extra" : S.blockIdx < 0 ? "Warm-up" : `Block ${S.blockIdx + 1} of 4`;
    $("progress").textContent = `${S.itemIdx + 1} / ${S.items.length}`;
    $("progressFill").style.width = `${(100 * S.itemIdx) / S.items.length}%`;
    renderMode();
    $("feedback").classList.add("hidden");
    $("feedback").innerHTML = "";
    hideEnv();
    status("");
    setTurn(readyText());
    setMascot("wave");
    S.itemShownAt = performance.now();
    prefetchModel(it.text);
    log("item_shown");
  }

  function readyText() {
    return S.turnMode === "handsfree" ? "🎙 Read the sentence aloud whenever you are ready." : "Hold Space and read the sentence aloud.";
  }

  function renderMode() {
    const eff = effectiveCond();
    $("modeLabel").textContent = COND[eff].label + (S.muted ? " (muted by you)" : "");
    $("modeInstr").textContent = S.muted ? "You turned feedback off. Say “unmute” to turn it back on."
      : COND[eff].instr + (S.type === "free" ? " Say “switch” to change the feedback mode." : "");
    $("btnMute").textContent = S.muted ? "Unmute feedback" : "Mute feedback";
  }

  function next(source) {
    if (M.rec || S.busy) return;
    log("next", { source, attempts: (S.attempts[currentItem().id] || []).length });
    S.itemIdx++;
    if (S.itemIdx < S.items.length) { showItem(); return; }
    $("progressFill").style.width = "100%";
    endBlock();
  }

  function endBlock() {
    $("practice").classList.add("hidden");
    log("block_end", { pending: S.pending.length });
    if (S.type === "free") {
      if (S.cond === "delayed" && !S.muted && S.pending.length) { showReview(); return; }
      showSummary(); return;
    }
    if (S.blockIdx < 0) { advance(); return; }      // warm-up: no survey
    if (S.cond === "delayed" && !S.muted && S.pending.length) { showReview(); return; }
    afterReview();
  }
  function afterReview() {
    $("review").classList.add("hidden");
    if (S.type === "free") { showSummary(); return; }
    if (S.isExtra) advance(); else showSurvey();
  }
  function advance() {
    const nextIdx = S.blockIdx + 1;
    if (nextIdx >= 4) { finish(); return; }
    startBlock(nextIdx, PROMPTS[BLOCK_SETS[nextIdx]]);
  }
  function finish() {
    if (S.type === "study") {
      $("finalForm").innerHTML = Q.html.sus() + Q.html.ranking() + Q.html.open() +
        `<p id="finalError" class="muted" role="alert"></p><button class="primary" type="submit">Finish</button>`;
      $("final").classList.remove("hidden");
      log("final_shown");
      return;
    }
    endSession();
  }
  function endSession() {
    log("session_end");
    voiceDelete();
    $("home").classList.add("hidden");
    renderDoneSummary();
    $("done").classList.remove("hidden");
  }

  function submitFinal(e) {
    e.preventDefault();
    const data = Object.fromEntries(new FormData($("finalForm")).entries());
    const ranks = Q.MODES.map(([k]) => data[k]);
    if (new Set(ranks).size !== 4) { $("finalError").textContent = "Please use each rank (1-4) once."; return; }
    const sus = Object.fromEntries(Object.entries(data).filter(([k]) => /^sus\d+$/.test(k)));
    const rank = Object.fromEntries(Q.MODES.map(([k]) => [k, Number(data[k])]));
    log("sus", { ...sus, sus_score: Q.susScore(sus) });
    log("preference", rank);
    log("open_comments", Object.fromEntries(Q.OPEN.map(([k]) => [k, (data[k] || "").trim()])));
    $("final").classList.add("hidden");
    endSession();
  }

  // ---------- free practice: home (lesson map), lessons, summary ----------
  function showHome() {
    S.lesson = null;
    ["practice", "summary", "review"].forEach((id) => $(id).classList.add("hidden"));
    $("home").classList.remove("hidden");
    window.scrollTo(0, 0);
    const mot = S.mot, P = mot ? MOT.progress : null;
    const streak = mot ? MOT.currentStreak() : 0;
    $("homeGreeting").textContent = !mot ? "Ready to practise?" : streak > 1 ? `🔥 ${streak}-day streak! Keep it going.`
      : P.attempts ? "Welcome back, matey!" : "Ahoy! I'm Papağan.";
    $("homeSub").textContent = mot ? (P.attempts ? "Pick a lesson, or improve a grade. Every try makes you clearer."
      : "I'll listen to you read short sentences and help you say every word clearly. Let's start with the warm-up!")
      : "Pick a lesson to practise.";
    if (mot) {
      const L = MOT.levelOf(P.xp), tx = MOT.todayXp();
      $("homeStats").innerHTML = `
        <div class="stat">${MOT.ring(tx / MOT.DAILY_GOAL, tx >= MOT.DAILY_GOAL ? "✓" : `${tx}`, 58)}<span>Daily goal<br><b>${Math.min(tx, MOT.DAILY_GOAL)}/${MOT.DAILY_GOAL} XP</b></span></div>
        <div class="stat"><span class="big">🔥 ${streak}</span><span>day streak</span></div>
        <div class="stat lv"><span>Level ${L.idx} · <b>${L.name}</b></span>
          <div class="lvbar"><div style="width:${Math.round(L.frac * 100)}%"></div></div>
          <span class="small muted">${L.nextAt ? `${L.nextAt - P.xp} XP to next level` : "Top level!"} · ${P.xp} XP</span></div>`;
    } else $("homeStats").innerHTML = "";
    $("homeStats").classList.toggle("hidden", !mot);
    $("lessonPath").innerHTML = LESSONS.map((L, i) => {
      const open = !mot || MOT.unlocked(L);
      const rec = mot ? P.lessons[L.key] : null;
      const mastery = mot ? MOT.mastery(L.key) : "";
      const btn = !open ? `<span class="muted small">🔒 Unlocks after ${L.unlock} lessons with 2★</span>`
        : `<button class="${rec ? "" : "primary"}" data-lesson="${L.key}">${!rec ? "Start" : rec.stars < 3 ? "Improve grade" : "Practise again"}</button>`;
      return `<li class="node ${open ? "" : "locked"} ${rec?.stars >= 3 ? "mastered" : ""}" style="--i:${i}">
        <span class="node-icon">${open ? L.icon : "🔒"}</span>
        <div class="node-body"><b>${esc(L.title)}</b><span class="small muted">${esc(L.focus)}</span>
          <span class="chips"><span class="chip lvl-${L.level.toLowerCase()}">${L.level}</span>
          ${mot && rec ? `<span class="chip">${mastery}</span>${MOT.starsHtml(rec.stars)}<span class="chip">best ${rec.best}%</span>` : ""}</span></div>
        ${btn}</li>`;
    }).join("");
    $("lessonPath").querySelectorAll("[data-lesson]").forEach((b) => b.addEventListener("click", () => {
      const L = LESSONS.find((x) => x.key === b.dataset.lesson);
      startLesson(L.key, L.title, PROMPTS[L.key]);
    }));
    const weak = mot ? MOT.weakest(ALL_ITEMS()) : [];
    $("btnWeakest").classList.toggle("hidden", !weak.length);
    $("badgeShelf").innerHTML = mot ? Object.entries(MOT.BADGES).map(([id, [icon, title, desc]]) =>
      `<span class="badge ${P.badges[id] ? "" : "off"}" title="${desc}"><span class="badge-icon">${icon}</span>${title}</span>`).join("")
      : `<span class="muted">Turn on motivation features in setup to collect badges.</span>`;
    $("btnShareHome").classList.toggle("hidden", !mot);
    log("home_shown");
  }

  function startLesson(key, title, items) {
    S.freeCond = document.querySelector('input[name="freeMode"]:checked')?.value || "immediate";
    S.cond = S.freeCond;
    S.lesson = { key, title, items, runBest: {}, badges: [], xp0: S.mot ? MOT.progress.xp : 0, lvl0: S.mot ? MOT.levelOf(MOT.progress.xp).idx : 0 };
    if (S.mot) MOT.modeUsed(S.cond).forEach((b) => MOT.toast(`New badge: ${MOT.badgeChip(b)}`, 2600));
    $("home").classList.add("hidden");
    log("lesson_start", { key, mode: S.cond, n: items.length });
    startBlock(-1, items);
  }

  function showSummary() {
    const Ls = S.lesson;
    if (!S.mot || !Ls) { showHome(); return; }
    const res = MOT.lessonEnd(Ls.key === "review" ? "review" : Ls.key, Ls.items, Ls.runBest);
    const badges = [...new Set([...Ls.badges, ...res.badges])];
    const P = MOT.progress, L = MOT.levelOf(P.xp), gained = P.xp - Ls.xp0;
    const weakHere = Ls.items.filter((it) => (Ls.runBest[it.id] ?? 0) < 80);
    renderHud();
    const box = $("summary");
    box.innerHTML = `
      <div class="sum-head">${mascotImg(res.stars >= 2 ? "wave" : "happy", "hero bob")}
        <div><p class="kicker">${esc(Ls.title)} complete</p>
          <h2>${res.label}!</h2>
          ${MOT.starsHtml(res.stars, "big")}
          <p class="grade"><b>${res.pct}%</b> · grade ${res.letter}${res.isNewBest && res.prevBest !== null ? ` <span class="chip new">New best! (was ${res.prevBest}%)</span>` : ""}</p>
          <p class="muted">${res.stars >= 3 ? "Every word came through clearly. Papağan is proud of you!"
            : res.stars >= 1 ? "Nice work. Practise the sentences below to earn more stars."
            : "Good effort! Listen to the model and try the sentences again. Each try gets easier."}</p></div></div>
      <div class="sum-xp"><span class="xp-gain">+${gained} XP</span>
        <div style="flex:1"><span>Level ${L.idx} · <b>${L.name}</b>${L.idx > Ls.lvl0 ? ` <span class="chip new">Level up!</span>` : ""}</span>
        <div class="lvbar"><div style="width:${Math.round(L.frac * 100)}%"></div></div></div></div>
      <h3>Your sentences</h3>
      <ul class="sum-list">${Ls.items.map((it) => {
        const sc = Ls.runBest[it.id];
        return `<li><span class="sum-text">${esc(it.text)}</span>
          <span class="sbar"><span style="width:${sc ?? 0}%" class="${sc >= 90 ? "hi" : sc >= 75 ? "mid" : "lo"}"></span></span>
          <b class="sum-score">${sc ?? "–"}</b>
          ${sc == null || sc < 80 ? `<button class="small-btn" data-again="${it.id}">Practise again</button>` : `<span class="ok-tag">✓</span>`}</li>`;
      }).join("")}</ul>
      ${badges.length ? `<h3>New badges</h3><div class="badges">${badges.map(MOT.badgeChip).join("")}</div>` : ""}
      <div class="row">
        ${weakHere.length ? `<button class="primary" id="sumWeak">🎯 Practise the ${weakHere.length} weakest again</button>` : ""}
        <button id="sumShare">📣 Share</button>
        <button id="sumHome">Back to lessons</button>
      </div>`;
    box.classList.remove("hidden");
    window.scrollTo(0, 0);
    if (res.stars >= 2 || L.idx > Ls.lvl0) MOT.confetti();
    log("lesson_end", { key: Ls.key, pct: res.pct, stars: res.stars, xp_gained: gained, badges, scores: res.scores });
    box.querySelectorAll("[data-again]").forEach((b) => b.addEventListener("click", () => {
      const it = Ls.items.find((x) => x.id === b.dataset.again);
      box.classList.add("hidden"); startLesson("review", "Practice again", [it]);
    }));
    $("sumWeak")?.addEventListener("click", () => { box.classList.add("hidden"); startLesson("review", "Practice again", weakHere); });
    $("sumShare").addEventListener("click", () => MOT.share({ title: `I finished “${Ls.title}”!`, stars: res.stars, pct: res.pct }, (net) => log("share", { net, where: "lesson" })));
    $("sumHome").addEventListener("click", () => { box.classList.add("hidden"); showHome(); });
  }

  function renderDoneSummary() {
    const box = $("doneSummary");
    if (!S.mot) { box.innerHTML = ""; return; }
    const ids = Object.keys(S.sessionBest);
    const pct = ids.length ? Math.round(ids.reduce((a, k) => a + S.sessionBest[k], 0) / ids.length) : 0;
    const g = MOT.grade(pct), L = MOT.levelOf(MOT.progress.xp);
    box.innerHTML = ids.length ? `<div class="sum-xp"><div>${MOT.starsHtml(g.stars, "big")}<p class="grade"><b>${pct}%</b> average over ${ids.length} sentences</p></div>
      <div style="flex:1"><span>Level ${L.idx} · <b>${L.name}</b> · 🔥 ${MOT.currentStreak()}-day streak</span>
      <div class="lvbar"><div style="width:${Math.round(L.frac * 100)}%"></div></div></div></div>
      <div class="row"><button id="doneShare">📣 Share my progress</button></div>` : "";
    $("doneShare")?.addEventListener("click", () => MOT.share({ title: "I practised my English pronunciation today!", stars: g.stars, pct }, (net) => log("share", { net, where: "done" })));
  }

  function renderHud() { if (S.mot) $("hud").innerHTML = MOT.hudHtml(); }
  function mascotImg(pose, cls) { return MOT.mascot(pose, cls); }
  function setMascot(pose) {
    const slot = $("mascotSlot");
    if (!S.mot) { slot.classList.add("hidden"); return; }
    slot.classList.remove("hidden");
    if (slot.dataset.pose !== pose) { slot.dataset.pose = pose; slot.innerHTML = MOT.mascot(pose, "slot pop"); }
  }

  // ---------- feedback rendering ----------
  const TAG = { ok: "", missed: "not heard", substituted: "heard differently", low_conf: "unclear" };

  function scoreHtml(rec) {
    if (!S.mot || !rec.mot) return "";
    if (!rec.counted) return `<div class="scorebox muted">This try was not scored because the recording wasn't clear.</div>`;
    const m = rec.mot;
    return `<div class="scorebox">${MOT.ring(m.score / 100, m.score, 64)}
      <div><b>Sentence score ${m.score}</b>${m.improvedBy ? ` <span class="chip new">+${m.improvedBy} better!</span>` : ""}
      <br><span class="muted small">Best so far: ${m.best ?? m.score}</span>
      <p class="cheer">🦜 ${MOT.cheer(m.score)}</p></div></div>`;
  }

  function feedbackHtml(rec, item) {
    const r = rec.result;
    const clear = r.words.filter((w) => w.status === "ok").length;
    const words = r.words.map((w) => {
      const tag = TAG[w.status] ? `<span class="tag">${TAG[w.status]}</span>` : "";
      const heard = w.status === "substituted" && w.heard ? ` title="sounded like: ${esc(w.heard)}"` : "";
      return `<span class="w ${w.status}" data-word="${esc(w.target)}"${heard} role="button" tabindex="0"
               aria-label="${esc(w.target)}${TAG[w.status] ? ", " + TAG[w.status] : ""}">${esc(w.target)}${tag}</span>`;
    }).join(" ");
    const flagged = r.words.filter((w) => w.status !== "ok");
    const tips = [];
    for (const w of flagged) {
      const t = TIPS.find((t) => t.re.test(w.target));
      if (t && !tips.includes(t.tip)) tips.push(t.tip);
      if (tips.length >= 2) break;
    }
    const heading = flagged.length
      ? `${clear} of ${r.words.length} words were clear. You could check: <b>${flagged.slice(0, 3).map((w) => esc(w.target)).join(", ")}</b>.`
      : `All ${r.words.length} words were clear. Well done.`;
    return `
      ${scoreHtml(rec)}
      <p>${heading}</p>
      <div class="words">${words}</div>
      <p class="legend">Underline styles: solid = heard differently, dotted = not heard, dashed = unclear. Click a word to hear it.</p>
      ${tips.length ? `<ul class="tips">${tips.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : ""}
      <div class="row">
        <button data-act="mine">▶ My recording</button>
        <button data-act="model">▶ Model</button>
        <button data-act="slow">▶ Model, slowly</button>
        ${S.voice.on ? voiceButtonHtml(item) : ""}
      </div>
      ${item.alts?.length ? `<p class="muted">Another way to say it: “${esc(item.alts[0])}” <button data-act="alt">▶</button></p>` : ""}
      <p class="muted small">Speech rate ${r.speech_rate_wpm} words/min · long pauses: ${r.long_pauses}${r.engine === "mock" ? " · <b>MOCK scorer</b>" : ""}</p>`;
  }

  function wireFeedback(root, rec, item, context) {
    root.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", () => {
      const act = b.dataset.act;
      log("fb_action", { act, context, attempt: rec.attempt });
      if (act === "mine") playUrl(rec.url);
      if (act === "model") speak(item.text, 0.95);
      if (act === "slow") speak(item.text, 0.7);
      if (act === "alt") speak(item.alts[0], 0.95);
      if (act === "myvoice" && S.voice.ready.has(item.id)) {
        playUrl(`${VOICE_URL}/voice/audio/${encodeURIComponent(S.pid)}/${encodeURIComponent(item.id)}.wav`);
      }
    }));
    root.querySelectorAll(".w").forEach((el) => {
      const say = () => { log("fb_word", { word: el.dataset.word, context }); speak(el.dataset.word, 0.7); };
      el.addEventListener("click", say);
      el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); say(); } });
    });
  }

  function showFeedback(rec, context) {
    rec.shown = true;
    const box = $("feedback");
    box.innerHTML = feedbackHtml(rec, currentItem()) + `<p class="muted">Say the sentence again to retry, or say “next”.</p>`;
    box.classList.remove("hidden");
    wireFeedback(box, rec, currentItem(), context);
    chime();
    status(rec.result.flagged.length ? "Feedback shown below." : "All words were clear.");
    if (S.mot && rec.counted) {
      setMascot(rec.mot.score >= 75 ? "happy" : "tip");
      (rec.pendingBadges || []).forEach((b) => MOT.toast(`New badge: ${MOT.badgeChip(b)}`, 2600));
      rec.pendingBadges = [];
      if (rec.mot.score >= 95) MOT.confetti(1500);
    }
    log("fb_shown", { context, attempt: rec.attempt, n_flagged: rec.result.flagged.length });
  }

  function showReview() {
    const list = $("reviewList");
    list.innerHTML = "";
    const latest = new Map();
    S.pending.forEach((p) => latest.set(p.item.id, p));
    latest.forEach(({ item, rec }) => {
      rec.shown = true;
      const div = document.createElement("div");
      div.className = "review-item";
      div.innerHTML = `<p class="target" style="font-size:1.1rem">${esc(item.text)}</p>` + feedbackHtml(rec, item);
      wireFeedback(div, rec, item, "delayed");
      list.appendChild(div);
    });
    $("btnToSurvey").textContent = S.type === "free" ? "See my results" : "Continue";
    log("fb_shown", { context: "delayed_review", n_items: latest.size });
    $("review").classList.remove("hidden");
  }

  // ---------- survey (per block) ----------
  const LIKERT = [
    ["comfort", "I felt comfortable speaking in this block."],
    ["embarrass", "I felt embarrassed by the feedback."],
    ["useful", "The feedback helped me improve my speech."],
    ["control", "I felt in control of when I received feedback."],
    ["interrupt", "The feedback interrupted my speaking."],
  ];
  function showSurvey() {
    const f = $("surveyForm");
    f.innerHTML = Q.html.tlx() + `<h3>How did this block feel?</h3>` + LIKERT.map(([k, q]) => `
      <fieldset><legend>${q}</legend><div class="likert">
        ${[1,2,3,4,5,6,7].map((v) => `<label><input type="radio" name="${k}" value="${v}" required>${v}</label>`).join("")}
      </div><span class="muted">1 = strongly disagree, 7 = strongly agree</span></fieldset>`).join("") + `
      <fieldset><legend>Would you like to practise one optional extra sentence in this mode?</legend>
        <label><input type="radio" name="extra" value="yes" required> Yes</label>
        <label><input type="radio" name="extra" value="no"> No, continue</label>
      </fieldset>
      <button class="primary" type="submit">Submit</button>`;
    $("survey").classList.remove("hidden");
  }
  function submitSurvey(e) {
    e.preventDefault();
    const data = Object.fromEntries(new FormData($("surveyForm")).entries());
    log("survey", data);
    $("survey").classList.add("hidden");
    if (data.extra === "yes") startBlock(S.blockIdx, [PROMPTS.extra[S.blockIdx]], true);
    else advance();
  }

  // ---------- audio output (VAD pauses while anything plays, so it is not recorded) ----------
  // Model voice: a natural voice generated on this laptop (Kokoro or Piper, see backend/tts.py);
  // otherwise the most natural voice the browser offers.
  function holdMic() { S.playing = true; }
  function releaseMic() { setTimeout(() => { S.playing = false; }, 400); }
  function autoVoice() {
    if (S.tts.natural) return S.profile?.range === "lower" ? "us_male" : "us_female";
    const b = bestBrowserVoice();
    return b ? "browser:" + b.name : "browser:";
  }
  function chosenVoice() { const v = $("voiceSelect").value; return v === "auto" ? autoVoice() : v; }
  function voiceLabel(v) {
    if (v.startsWith("browser:")) return (v.slice(8) || "browser default") + " (browser)";
    return (S.tts.voices.find((x) => x.id === v)?.label || v) + " (natural)";
  }
  function ttsUrl(text, rate) {
    const speed = rate >= 0.9 ? 1.0 : rate >= 0.7 ? 0.8 : 0.7;
    return `/api/tts?text=${encodeURIComponent(text)}&voice=${encodeURIComponent(chosenVoice())}&speed=${speed}`;
  }
  function prefetchModel(text) {
    if (S.tts.natural && !chosenVoice().startsWith("browser:")) fetch(ttsUrl(text, 0.95)).catch(() => {});
  }
  function speak(text, rate = 1) {
    const v = chosenVoice();
    if (S.tts.natural && !v.startsWith("browser:")) {
      playUrl(ttsUrl(text, rate), () => browserSpeak(text, rate));
      return;
    }
    browserSpeak(text, rate, v.slice(8));
  }
  function bestBrowserVoice() {
    if (!("speechSynthesis" in window)) return null;
    const vs = speechSynthesis.getVoices().filter((v) => /^en[-_]/i.test(v.lang));
    const score = (v) => (/natural|neural/i.test(v.name) ? 6 : 0) + (/online/i.test(v.name) ? 3 : 0) + (/google/i.test(v.name) ? 3 : 0) +
      (/aria|jenny|guy|ava|andrew|emma|brian|samantha|daniel|libby|sonia|ryan/i.test(v.name) ? 2 : 0) + (/en[-_]US/i.test(v.lang) ? 1 : 0);
    return vs.sort((a, b) => score(b) - score(a))[0] || null;
  }
  // Chrome quirks handled here: voices load late, speak() right after cancel() is sometimes dropped,
  // long utterances can stall, and onend may never fire (which would keep the microphone paused).
  let currentUtterance = null, speakGuard = null;
  async function browserSpeak(text, rate, name) {
    if (!("speechSynthesis" in window)) { voiceProblem("This browser has no speech voice. Use Chrome or Edge, or install the natural voice."); return; }
    if (!speechSynthesis.getVoices().length) {   // voices load asynchronously
      await new Promise((r) => { const t = setTimeout(r, 1500); speechSynthesis.addEventListener("voiceschanged", () => { clearTimeout(t); r(); }, { once: true }); });
    }
    const voices = speechSynthesis.getVoices();
    if (!voices.length) { voiceProblem("No speech voices were found. In Windows: Settings → Time & language → Speech → add an English voice, or install the natural voice."); return; }
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    const voice = voices.find((v) => v.name === name) || bestBrowserVoice();
    if (voice) u.voice = voice;
    u.lang = voice?.lang || "en-US"; u.rate = rate; u.volume = 1;
    currentUtterance = u;                      // keep a reference: Chrome can garbage-collect it mid-speech
    holdMic();
    let started = false;
    const done = () => { clearTimeout(speakGuard); releaseMic(); };
    u.onstart = () => { started = true; };
    u.onend = done;
    u.onerror = (e) => { done(); if (e.error !== "interrupted" && e.error !== "canceled") { voiceProblem("The browser voice failed (" + e.error + ")."); log("tts_error", { engine: "browser", err: e.error }); } };
    clearTimeout(speakGuard);
    speakGuard = setTimeout(done, 1500 + text.length * 120 / rate);   // never leave the mic paused
    setTimeout(() => {
      speechSynthesis.resume();
      speechSynthesis.speak(u);
      setTimeout(() => {                       // nothing started: try once more (Chrome sometimes drops the first one)
        if (!started && !speechSynthesis.speaking) { speechSynthesis.cancel(); speechSynthesis.speak(u); }
      }, 700);
    }, 80);
  }
  function voiceProblem(msg) {
    if (!$("practice").classList.contains("hidden")) status("🔇 " + msg);
    else $("calibStatus").textContent = "🔇 " + msg;
  }
  function playUrl(url, onFail) {
    const a = new Audio(url);
    holdMic();
    a.onended = releaseMic;
    a.onerror = () => { releaseMic(); log("tts_error", { engine: "file", url: url.slice(0, 60) }); onFail?.(); };
    a.play().catch((e) => { releaseMic(); log("tts_error", { engine: "file", err: String(e).slice(0, 80) }); onFail?.(); });
  }
  function populateVoices() {
    const sel = $("voiceSelect"), cur = sel.value;
    const nat = S.tts.voices.map((v) => `<option value="${esc(v.id)}">Natural: ${esc(v.label)}</option>`).join("");
    const br = ("speechSynthesis" in window ? speechSynthesis.getVoices() : []).filter((v) => /^en[-_]/i.test(v.lang))
      .map((v) => `<option value="browser:${esc(v.name)}">Browser: ${esc(v.name)}</option>`).join("");
    sel.innerHTML = `<option value="auto">Auto: ${S.tts.natural ? "natural voice that matches your voice range" : "most natural browser voice"}</option>` + nat + br;
    if ([...sel.options].some((o) => o.value === cur)) sel.value = cur;
  }
  function beep(freq, ms, when = 0) {
    if (!M.ctx) return;
    const o = M.ctx.createOscillator(), g = M.ctx.createGain();
    o.frequency.value = freq; g.gain.value = 0.05;
    o.connect(g).connect(M.ctx.destination);
    const t = M.ctx.currentTime + when;
    o.start(t); o.stop(t + ms / 1000);
  }
  function chime() { holdMic(); beep(660, 90); beep(880, 120, 0.12); releaseMic(); }

  // ---------- "Model in my voice" (golden speaker) ----------
  // Optional. The learner hears the sentence with native-like pronunciation in their own voice.
  // Flow: collect clear attempts -> enrol (clone) -> generate every sentence in the background
  //       -> button appears when that sentence is ready -> everything deleted at session end.
  async function voiceAvailable() {
    try {
      const r = await fetch(`${VOICE_URL}/voice/health`, { signal: AbortSignal.timeout(2000) });
      if (!r.ok) throw new Error(r.status);
      const h = await r.json();
      log("voice_service", { engine: h.engine });
      return true;
    } catch (e) {
      log("voice_unavailable", { msg: String(e).slice(0, 120) });
      $("calibStatus").textContent = "Voice service not running, so “Model in my voice” is off for this session.";
      return false;
    }
  }

  function voiceCollect(blob, result) {
    const v = S.voice;
    if (!v.on || v.enrolled || v.enrolling || result.accuracy < VOICE_MIN_ACC) return;
    v.clips.push(blob);
    v.secs += result.duration_s || 0;
    if (v.clips.length >= 2 && v.secs >= VOICE_MIN_S) voiceEnroll();
  }

  async function voiceEnroll() {
    const v = S.voice;
    v.enrolling = true;
    const fd = new FormData();
    fd.append("pid", S.pid);
    v.clips.forEach((b, i) => fd.append("clips", b, `clip${i}.wav`));
    try {
      const r = await fetch(`${VOICE_URL}/voice/enroll`, { method: "POST", body: fd });
      if (!r.ok) throw new Error(await r.text());
      const j = await r.json();
      v.enrolled = true; v.clips = [];   // the browser copy is no longer needed
      log("voice_enrolled", { ref_s: j.ref_s });
      const p = await fetch(`${VOICE_URL}/voice/prepare`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pid: S.pid, items: voiceItems() }),
      });
      if (!p.ok) throw new Error(await p.text());
      v.timer = setInterval(voicePoll, 3000);
    } catch (e) {
      log("voice_error", { step: "enroll", msg: String(e.message || e).slice(0, 200) });
    } finally {
      v.enrolling = false;
    }
  }

  // Sentences in the order the participant will meet them: rest of this block first.
  function voiceItems() {
    const list = [...S.items.slice(S.itemIdx)];
    if (S.type === "study") {
      for (let i = Math.max(S.blockIdx + 1, 0); i < 4; i++) list.push(...PROMPTS[BLOCK_SETS[i]]);
      list.push(...PROMPTS.extra, ...PROMPTS.warmup);
    } else {
      list.push(...ALL_ITEMS());
    }
    const seen = new Set();
    return list.filter((it) => !seen.has(it.id) && seen.add(it.id)).map((it) => ({ id: it.id, text: it.text }));
  }

  async function voicePoll() {
    const v = S.voice;
    try {
      const r = await fetch(`${VOICE_URL}/voice/status/${encodeURIComponent(S.pid)}`);
      const st = await r.json();
      if (st.error) { clearInterval(v.timer); log("voice_error", { step: "service", msg: st.error }); return; }
      for (const id of st.ready || []) {
        if (v.ready.has(id)) continue;
        v.ready.add(id);
        document.querySelectorAll(`[data-act="myvoice"][data-item="${CSS.escape(id)}"]`).forEach((b) => {
          b.disabled = false; b.textContent = "▶ Model in my voice";
        });
      }
      if (st.total && v.ready.size + (st.failed || []).length >= st.total) {
        clearInterval(v.timer);
        log("voice_ready_all", { ready: v.ready.size, failed: (st.failed || []).length });
      }
    } catch (e) { /* service busy or stopped; try again next tick */ }
  }

  function voiceButtonHtml(item) {
    const ok = S.voice.ready.has(item.id);
    return `<button data-act="myvoice" data-item="${esc(item.id)}"${ok ? "" : " disabled"}>${
      ok ? "▶ Model in my voice" : "Model in my voice (preparing…)"}</button>`;
  }

  function voiceDelete() {
    const v = S.voice;
    if (!v.on) return;
    clearInterval(v.timer);
    v.clips = []; v.ready.clear(); v.on = false;
    fetch(`${VOICE_URL}/voice/${encodeURIComponent(S.pid)}`, { method: "DELETE", keepalive: true })
      .then(() => log("voice_deleted"))
      .catch(() => log("voice_error", { step: "delete" }));
  }
  window.addEventListener("pagehide", voiceDelete);

  // ---------- helpers ----------
  function status(t) { $("status").textContent = t; }
  function setTurn(t, rec = false) { $("turnState").textContent = t; $("turnState").classList.toggle("rec", rec); updateRecBtn(); }
  function updateRecBtn() {
    const b = $("btnRec");
    if (!b) return;
    b.textContent = M.rec ? "■ Stop recording" : "🎙 Start recording";
    b.classList.toggle("on", !!M.rec);
    b.disabled = S.busy || (S.playing && !M.rec);
  }
  function toggleRecording(source) {
    if ($("practice").classList.contains("hidden") || S.busy) return;
    if (M.rec) { stopSource = source; log("stop_pressed", { source, rec_source: M.recSource }); endCapture(); }
    else { window.speechSynthesis?.cancel(); S.playing = false; startCapture(source); }
  }
  function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
  function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

  // ---------- wiring ----------
  function updateOrderPreview() {
    const pid = $("pid").value.trim() || "P01";
    $("orderPreview").textContent = $("sessionType").value === "study"
      ? "Condition order for " + pid + ": warm-up → " + orderFor(pid).map((c) => COND[c].label).join(" → ")
      : "Free practice: the learner picks lessons and when feedback appears, and can say “switch” to change it.";
  }

  $("btnCalibrate").addEventListener("click", calibrate);
  $("btnTestVoice").addEventListener("click", () => {
    $("calibStatus").textContent = "Playing the model voice: " + voiceLabel(chosenVoice()) + ". If you hear nothing, check the volume and the output device.";
    speak("Hello! I'm Papağan. Listen carefully, then repeat after me.", 0.95);
  });
  $("btnVoiceCheck").addEventListener("click", voiceCheck);
  $("btnStart").addEventListener("click", start);
  $("pid").addEventListener("input", updateOrderPreview);
  $("sessionType").addEventListener("change", () => {
    $("motivationOn").checked = $("sessionType").value === "free";   // off by default in the study
    updateOrderPreview();
  });
  $("micSelect").addEventListener("change", async () => {
    M.ready = false;
    if (await initMic($("micSelect").value)) { $("calibStatus").textContent = "Microphone changed. Please check the room again."; $("btnStart").disabled = true; }
  });
  $("btnRec").addEventListener("click", () => toggleRecording("screen"));
  $("btnHelp").addEventListener("click", () => execute("HELP", "screen"));
  $("btnListen").addEventListener("click", () => execute("LISTEN", "screen"));
  $("btnMute").addEventListener("click", () => execute(S.muted ? "UNMUTE" : "MUTE", "screen"));
  $("btnNext").addEventListener("click", () => execute("NEXT", "screen"));
  $("btnToSurvey").addEventListener("click", afterReview);
  $("surveyForm").addEventListener("submit", submitSurvey);
  $("backgroundForm").addEventListener("submit", submitBackground);
  $("finalForm").addEventListener("submit", submitFinal);
  $("btnWeakest").addEventListener("click", () => startLesson("review", "Practice again", MOT.weakest(ALL_ITEMS())));
  $("btnEndFree").addEventListener("click", endSession);
  $("btnShareHome").addEventListener("click", () => MOT.share({ title: "I'm practising my English pronunciation!" }, (net) => log("share", { net, where: "home" })));

  // Keyboard backup: push-to-talk + shortcuts
  document.addEventListener("keydown", (e) => {
    if (["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName)) return;
    if ($("practice").classList.contains("hidden")) return;
    if (e.code === "Space") { e.preventDefault(); if (!e.repeat && !M.rec) startCapture("key"); }
    else if (e.key === "r" || e.key === "R") toggleRecording("screen");
    else if (e.key === "h" || e.key === "H") execute("HELP", "key");
    else if (e.key === "l" || e.key === "L") execute("LISTEN", "key");
    else if (e.key === "m" || e.key === "M") execute(S.muted ? "UNMUTE" : "MUTE", "key");
    else if (e.key === "n" || e.key === "N") execute("NEXT", "key");
  });
  document.addEventListener("keyup", (e) => { if (e.code === "Space" && M.recSource === "key") endCapture(); });

  function loadHealth(retries = 10) {
    fetch("/api/health").then((r) => r.json()).then((h) => {
      const t = h.tts || {};
      S.tts = { natural: t.engine && t.engine !== "browser", engine: t.engine || "browser", voices: t.voices || [] };
      $("engine").textContent = `engine: ${h.engine} · voice: ${t.loading ? "loading…" : S.tts.engine}`;
      populateVoices();
      if (t.loading && retries > 0) setTimeout(() => loadHealth(retries - 1), 3000);
    }).catch(() => {});
  }
  loadHealth();
  if ("speechSynthesis" in window) speechSynthesis.onvoiceschanged = populateVoices;
  updateOrderPreview();
})();
