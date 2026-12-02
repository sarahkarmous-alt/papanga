/* Participant version: study only. Edit STUDY below before sharing the link. */
(() => {
  "use strict";
  const STUDY = {
    contact: "[team email, e.g. name@sabanciuniv.edu]",   // where participants send their results file
    minutes: "25–30",
  };
  const $ = (id) => document.getElementById(id);
  const LOG = window.STUDY_LOG, ASR = window.STUDY_ASR;

  // ---- lock the setup to the study ----
  $("sessionType").value = "study";
  $("motivationOn").checked = false;
  $("voiceConsent").checked = false;
  [$("sessionType"), $("motivationOn"), $("voiceConsent")].forEach((el) => el.closest("label").classList.add("hidden"));
  $("sessionType").dispatchEvent(new Event("change"));
  $("motivationOn").checked = false;
  $("pid").value = "";
  $("pid").placeholder = "e.g. P03";
  $("orderPreview").classList.add("hidden");
  document.querySelector("#setup h2").textContent = "Speech practice study";
  document.querySelector("#setup .setup-head p").textContent =
    "Thank you for taking part! You will read short English sentences aloud and get feedback on your pronunciation in different ways.";

  // ---- information and consent ----
  const info = document.createElement("div");
  info.className = "info";
  info.innerHTML = `
    <h3>Before you start</h3>
    <ul>
      <li><b>Time:</b> about ${STUDY.minutes} minutes. Please use <b>Chrome or Edge</b> on a laptop, in a quiet room, with <b>headphones</b>.</li>
      <li><b>What you do:</b> a short warm-up, then 4 blocks of 4 sentences. After each block, a few questions; at the end, a short questionnaire.</li>
      <li><b>Privacy:</b> your voice is analysed <b>on this computer only</b>. Recordings are never saved or sent. At the end you download a results file
        (your answers, scores and the words recognised) and send it to us. Only your participant code identifies you.</li>
      <li><b>Voluntary:</b> you can stop at any time without giving a reason; just close the page and don't send the file.</li>
      <li><b>Questions:</b> ${esc(STUDY.contact)}</li>
    </ul>
    <label class="consent"><input type="checkbox" id="studyConsent"> I have read this information and agree to take part.</label>
    <div class="model-load"><span id="modelText">Preparing the speech recogniser…</span>
      <div class="mbar"><div id="modelBar" style="width:0%"></div></div>
      <span class="small muted">The first time, this downloads about 80 MB; later visits load faster.</span></div>`;
  $("setup").insertBefore(info, document.querySelector("#setup label"));

  const pidLabel = $("pid").closest("label");
  pidLabel.firstChild.textContent = "Your participant code (from the research team) ";

  // ---- start only with consent, a valid code and the model loaded ----
  const startBtn = $("btnStart"), calBtn = $("btnCalibrate");
  function gate() {
    const ok = $("studyConsent").checked;
    calBtn.disabled = !ok;
    if (!ASR.ready || !ok) startBtn.disabled = true;
  }
  setInterval(gate, 300);
  $("studyConsent").addEventListener("change", gate);
  startBtn.addEventListener("click", (e) => {
    const pid = $("pid").value.trim();
    if (!/^[A-Za-z0-9_-]{1,16}$/.test(pid)) {
      e.stopImmediatePropagation(); e.preventDefault();
      alert("Please enter the participant code you received from the research team (for example P03).");
      $("pid").focus();
    }
  }, true);

  // ---- model loading status ----
  function showModel() {
    if (ASR.error) {
      $("modelText").textContent = "The speech recogniser could not load: " + ASR.error + " Please check your internet connection and reload the page, or use Chrome.";
      $("modelText").classList.add("err");
      return;
    }
    $("modelBar").style.width = Math.round(ASR.progress * 100) + "%";
    $("modelText").textContent = ASR.ready ? "✓ Speech recogniser ready." : `Loading the speech recogniser… ${Math.round(ASR.progress * 100)}%`;
    if (ASR.ready) { $("engine").textContent = "engine: " + ASR.name; info.querySelector(".model-load").classList.add("done"); }
  }
  ["asr-progress", "asr-ready", "asr-error"].forEach((n) => window.addEventListener(n, showModel));
  showModel();

  // ---- results download ----
  function download(pid) {
    const blob = new Blob([LOG.text(pid)], { type: "application/x-ndjson" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${pid}.jsonl`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  // always-available "save so far" (in case the browser crashes or the participant stops early)
  const saveBar = document.createElement("div");
  saveBar.className = "savebar hidden";
  saveBar.innerHTML = `<button id="saveSoFar" type="button">⬇ Save my results so far</button>`;
  document.body.appendChild(saveBar);
  $("saveSoFar").addEventListener("click", () => LOG.pid && download(LOG.pid));

  window.addEventListener("study-log", (e) => {
    const ev = e.detail;
    if (ev.event === "session_start") saveBar.classList.remove("hidden");
    if (ev.event === "session_end") {
      saveBar.classList.add("hidden");
      let box = $("sendBox");
      if (!box) { box = document.createElement("div"); box.id = "sendBox"; $("done").appendChild(box); }
      box.innerHTML = `<div class="sendbox">
        <h3>Last step: send us your results</h3>
        <ol><li>Click the button below. It saves a file called <b>${esc(ev.pid)}.jsonl</b> (usually into Downloads).</li>
            <li>Email that file to <b>${esc(STUDY.contact)}</b>.</li></ol>
        <button class="primary" id="dlResults" type="button">⬇ Download my results</button>
        <p class="small muted">The file contains your answers, scores and the words the recogniser heard. It contains no audio.</p></div>`;
      $("dlResults").addEventListener("click", () => download(ev.pid));
      download(ev.pid);   // also start the download straight away
    }
  });

  // unfinished results from an earlier visit (browser closed or crashed)
  const old = LOG.pending();
  if (old.length) {
    const b = document.createElement("div");
    b.className = "env";
    b.innerHTML = `<p>Results from an earlier visit are saved in this browser (${old.map(esc).join(", ")}).</p>` +
      old.map((p) => `<button type="button" data-old="${esc(p)}">⬇ Download ${esc(p)}.jsonl</button>`).join(" ");
    $("setup").insertBefore(b, $("setup").firstChild);
    b.querySelectorAll("[data-old]").forEach((x) => x.addEventListener("click", () => download(x.dataset.old)));
  }

  function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
})();
