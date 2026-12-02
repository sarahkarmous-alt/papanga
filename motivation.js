/* Motivation layer with Papağan, the parrot mascot.

   Design rules (keep these in the report):
   - Effort is rewarded immediately (XP for every clear attempt), in every feedback mode.
   - Accuracy (scores, stars, Papağan's reaction to a result) is revealed only when feedback is revealed,
     so the feedback-timing conditions stay intact.
   - Practising a sentence again can only raise its best score: retrying is never punished.
   - Recordings that were not clear (noise, too quiet, distorted) do not count towards grades.
   - Progress is stored per participant code on this laptop (logs/progress/<code>.json). Sharing is
     always user-initiated and shares only level, streak and stars, never audio or the participant code.
*/
(() => {
  "use strict";
  const MASCOT = "Papağan";
  const POSE = { wave: "img/papagan_wave.png", listen: "img/papagan_listen.png", tip: "img/papagan_tip.png", happy: "img/papagan_happy.png" };
  const LEVELS = [
    [0, "Egg"], [60, "Hatchling"], [200, "Fledgling"], [400, "Chatterbox"],
    [700, "Songbird"], [1100, "Storyteller"], [1600, "Captain Papağan"],
  ];
  const DAILY_GOAL = 120;   // about two lessons a day
  const BADGES = {
    first_words: ["🪶", "First words", "Finished your first sentence."],
    perfect: ["💎", "Crystal clear", "Scored 95 or more on a sentence."],
    comeback: ["📈", "Comeback", "Raised a sentence score by 20 points or more."],
    persistent: ["🔁", "Never give up", "Tried one sentence 3 times or more."],
    lesson_master: ["🏴‍☠️", "Lesson master", "Got 3 stars in a lesson."],
    streak3: ["🔥", "3-day streak", "Practised 3 days in a row."],
    streak7: ["🌋", "7-day streak", "Practised 7 days in a row."],
    explorer: ["🧭", "Explorer", "Tried all four feedback modes."],
    challenger: ["⚓", "Challenger", "Finished the Challenge lesson."],
  };
  const CHEERS = {
    great: ["Shiver me timbers, that was clear!", "Excellent! Your words came through loud and clear.", "Brilliant pronunciation, matey!"],
    good: ["Good job! Just a word or two to polish.", "Nice! You're getting closer each time.", "Well done. One more try could make it perfect."],
    keep: ["Every try makes it easier. Let's listen and try again.", "Good effort! Listen to the model, then say it once more.", "Practice makes progress. You can do it!"],
  };

  let P = null, pid = null;
  const today = () => new Date().toLocaleDateString("en-CA");
  const yesterday = () => new Date(Date.now() - 864e5).toLocaleDateString("en-CA");
  const blank = () => ({ xp: 0, days: {}, streak: 0, lastDay: null, best: {}, tries: {}, lessons: {}, badges: {}, modes: {}, attempts: 0 });
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

  async function load(id) {
    pid = id;
    try { const r = await fetch(`/api/progress/${encodeURIComponent(id)}`); P = Object.assign(blank(), await r.json()); }
    catch { P = blank(); }
    return P;
  }
  function save() {
    if (!pid) return;
    fetch(`/api/progress/${encodeURIComponent(pid)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(P) }).catch(() => {});
  }

  // ---------- scores ----------
  // 0-100: mostly "were the words clear" (accuracy), plus a little fluency (speech rate, long pauses).
  function sentenceScore(r) {
    const acc = Math.max(0, Math.min(1, r.accuracy || 0));
    let flu = Math.min(1, (r.speech_rate_wpm || 0) / 110) - 0.1 * (r.long_pauses || 0);
    flu = Math.max(0, Math.min(1, flu));
    return Math.round(100 * (0.8 * acc + 0.2 * flu));
  }
  function grade(pct) {
    const stars = pct >= 90 ? 3 : pct >= 75 ? 2 : pct >= 60 ? 1 : 0;
    const letter = pct >= 90 ? "A" : pct >= 75 ? "B" : pct >= 60 ? "C" : "–";
    const label = pct >= 90 ? "Excellent" : pct >= 75 ? "Great work" : pct >= 60 ? "Good start" : "Keep practising";
    return { pct, stars, letter, label };
  }
  function mastery(key) {
    const L = P.lessons[key];
    if (!L) return "New";
    return L.stars >= 3 ? "Mastered" : L.stars >= 1 ? "Practised" : "Started";
  }

  // ---------- XP, levels, streak ----------
  function levelOf(xp) {
    let i = 0;
    while (i + 1 < LEVELS.length && xp >= LEVELS[i + 1][0]) i++;
    const [base, name] = LEVELS[i], nextAt = LEVELS[i + 1]?.[0] ?? null;
    return { idx: i + 1, name, base, nextAt, frac: nextAt ? (xp - base) / (nextAt - base) : 1 };
  }
  function currentStreak() { return P.lastDay === today() || P.lastDay === yesterday() ? P.streak : 0; }
  function todayXp() { return P.days[today()] || 0; }
  function addXp(n) {
    const before = levelOf(P.xp).idx;
    const t = today();
    if (P.lastDay !== t) { P.streak = P.lastDay === yesterday() ? P.streak + 1 : 1; P.lastDay = t; }
    P.xp += n; P.days[t] = (P.days[t] || 0) + n;
    const got = [];
    if (P.streak >= 3) got.push(...award("streak3"));
    if (P.streak >= 7) got.push(...award("streak7"));
    return { levelUp: levelOf(P.xp).idx > before, badges: got };
  }
  function award(id) {
    if (P.badges[id]) return [];
    P.badges[id] = today();
    return [id];
  }

  // Called for every scored sentence attempt. Returns what to show now (effort XP) and keeps the score for later.
  function attempt(itemId, result, { counted = true } = {}) {
    P.tries[itemId] = (P.tries[itemId] || 0) + 1;
    P.attempts++;
    const score = sentenceScore(result);
    const prev = P.best[itemId] ?? null;
    const out = { score, prevBest: prev, counted, xp: 0, badges: [], levelUp: false };
    if (!counted) { save(); return out; }
    if (prev === null || score > prev) P.best[itemId] = score;
    out.best = P.best[itemId];
    out.improvedBy = prev !== null && score > prev ? score - prev : 0;
    const xp = 5 + (prev === null ? 5 : 0);
    const r = addXp(xp);
    out.xp = xp; out.levelUp = r.levelUp; out.badges.push(...r.badges);
    out.badges.push(...award("first_words"));
    if (score >= 95) out.badges.push(...award("perfect"));
    if (out.improvedBy >= 20) out.badges.push(...award("comeback"));
    if (P.tries[itemId] >= 3) out.badges.push(...award("persistent"));
    save();
    return out;
  }
  function modeUsed(mode) {
    P.modes[mode] = true;
    const got = Object.keys(P.modes).length >= 4 ? award("explorer") : [];
    save();
    return got;
  }

  // End of a lesson: grade from the best score of each sentence in this run.
  function lessonEnd(key, items, runBest) {
    const scores = items.map((it) => runBest[it.id] ?? 0);
    const pct = Math.round(scores.reduce((a, b) => a + b, 0) / Math.max(scores.length, 1));
    const g = grade(pct);
    const prev = P.lessons[key];
    const isNewBest = !prev || pct > prev.best;
    P.lessons[key] = { best: Math.max(pct, prev?.best ?? 0), stars: Math.max(g.stars, prev?.stars ?? 0), runs: (prev?.runs ?? 0) + 1, last: today() };
    const bonus = 20 + 10 * g.stars + (prev && pct > prev.best ? Math.min(20, Math.round((pct - prev.best) / 2)) : 0);
    const r = addXp(bonus);
    const badges = [...r.badges];
    if (g.stars >= 3) badges.push(...award("lesson_master"));
    if (key === "extra") badges.push(...award("challenger"));
    save();
    return { ...g, key, scores, bonus, isNewBest, prevBest: prev?.best ?? null, levelUp: r.levelUp, badges };
  }
  function weakest(allItems, n = 4) {
    return allItems.filter((it) => P.best[it.id] != null && P.best[it.id] < 80)
      .sort((a, b) => P.best[a.id] - P.best[b.id]).slice(0, n);
  }
  function unlocked(lesson) {
    if (!lesson.unlock) return true;
    const good = ["warmup", "A", "B", "C", "D"].filter((k) => (P.lessons[k]?.stars ?? 0) >= 2).length;
    return good >= lesson.unlock;
  }

  // ---------- visuals ----------
  function mascot(pose = "wave", cls = "") {
    return `<img class="papagan ${cls}" src="${POSE[pose] || POSE.wave}" alt="${MASCOT}, the parrot mascot" draggable="false">`;
  }
  function starsHtml(n, size = "") {
    return `<span class="stars ${size}" aria-label="${n} of 3 stars">${[1, 2, 3].map((i) => `<span class="${i <= n ? "on" : ""}">★</span>`).join("")}</span>`;
  }
  function ring(pct, label, size = 64) {
    const r = 26, c = 2 * Math.PI * r, off = c * (1 - Math.max(0, Math.min(1, pct)));
    return `<svg class="ring" width="${size}" height="${size}" viewBox="0 0 64 64" aria-hidden="true">
      <circle cx="32" cy="32" r="${r}" class="ring-bg"/><circle cx="32" cy="32" r="${r}" class="ring-fg"
      stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${off.toFixed(1)}" transform="rotate(-90 32 32)"/>
      <text x="32" y="37" text-anchor="middle">${label}</text></svg>`;
  }
  function hudHtml() {
    const L = levelOf(P.xp), s = currentStreak();
    return `<span class="hud-item" title="Days in a row">🔥 <b>${s}</b></span>
      <span class="hud-item" title="Today's goal">${ring(todayXp() / DAILY_GOAL, todayXp() >= DAILY_GOAL ? "✓" : todayXp(), 30)}</span>
      <span class="hud-item level" title="${P.xp} XP">Lv ${L.idx} · ${L.name}</span>`;
  }
  function badgeChip(id) {
    const [icon, title, desc] = BADGES[id];
    return `<span class="badge" title="${desc}"><span class="badge-icon">${icon}</span>${title}</span>`;
  }
  function cheer(score) { return pick(score >= 90 ? CHEERS.great : score >= 70 ? CHEERS.good : CHEERS.keep); }

  function toast(html, ms = 2200) {
    const t = document.createElement("div");
    t.className = "toast";
    t.innerHTML = html;
    document.body.appendChild(t);
    requestAnimationFrame(() => t.classList.add("show"));
    setTimeout(() => { t.classList.remove("show"); setTimeout(() => t.remove(), 400); }, ms);
  }

  function confetti(ms = 2600) {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const cv = document.createElement("canvas");
    cv.className = "confetti";
    cv.width = innerWidth; cv.height = innerHeight;
    document.body.appendChild(cv);
    const ctx = cv.getContext("2d");
    const cols = ["#0F766E", "#E4572E", "#E39B2D", "#3A6EA5", "#7FB7A4", "#F2C94C"];
    const parts = Array.from({ length: 140 }, () => ({
      x: Math.random() * cv.width, y: -20 - Math.random() * cv.height * 0.4, r: 4 + Math.random() * 5,
      vx: -1.5 + Math.random() * 3, vy: 2 + Math.random() * 3.5, a: Math.random() * 6, va: -0.2 + Math.random() * 0.4,
      c: cols[Math.floor(Math.random() * cols.length)],
    }));
    const t0 = performance.now();
    (function frame(t) {
      ctx.clearRect(0, 0, cv.width, cv.height);
      for (const p of parts) {
        p.x += p.vx; p.y += p.vy; p.a += p.va;
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.a); ctx.fillStyle = p.c;
        ctx.fillRect(-p.r, -p.r / 2, p.r * 2, p.r); ctx.restore();
      }
      if (t - t0 < ms) requestAnimationFrame(frame); else cv.remove();
    })(t0);
  }

  // ---------- share card (only level, streak, stars; no participant code, no audio) ----------
  async function shareCard({ title, stars = 0, pct = null }) {
    const L = levelOf(P.xp), streak = currentStreak();
    const cv = document.createElement("canvas");
    cv.width = 1200; cv.height = 630;
    const g = cv.getContext("2d");
    const grad = g.createLinearGradient(0, 0, 1200, 630);
    grad.addColorStop(0, "#1B2A41"); grad.addColorStop(1, "#0F4C5C");
    g.fillStyle = grad; g.fillRect(0, 0, 1200, 630);
    const img = await new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = POSE.wave; });
    if (img) { const h = 520, w = img.width * h / img.height; g.drawImage(img, 1150 - w, 70, w, h); }
    g.fillStyle = "#7FD1C3"; g.font = "600 30px system-ui, sans-serif"; g.fillText("SPEECH REPAIR ASSISTANT", 70, 110);
    g.fillStyle = "#FFFFFF"; g.font = "700 64px system-ui, sans-serif";
    wrapText(g, title, 70, 200, 640, 74);
    g.font = "64px system-ui, sans-serif"; g.fillStyle = "#F2C94C";
    if (stars) g.fillText("★".repeat(stars) + "☆".repeat(3 - stars), 70, 390);
    g.fillStyle = "#DCE6EE"; g.font = "500 36px system-ui, sans-serif";
    g.fillText(`Level ${L.idx} · ${L.name}`, 70, 470);
    g.fillText(`🔥 ${streak}-day streak · ${P.xp} XP${pct != null ? ` · ${pct}%` : ""}`, 70, 525);
    g.fillStyle = "#9FB3C8"; g.font = "28px system-ui, sans-serif";
    g.fillText(`Practising English pronunciation with ${MASCOT} 🦜`, 70, 590);
    return new Promise((res) => cv.toBlob((b) => res(b), "image/png"));
  }
  function wrapText(g, text, x, y, maxW, lh) {
    const words = text.split(" "); let line = "";
    for (const w of words) {
      const t = line ? line + " " + w : w;
      if (g.measureText(t).width > maxW && line) { g.fillText(line, x, y); line = w; y += lh; } else line = t;
    }
    g.fillText(line, x, y);
  }
  async function share(opts, onLog = () => {}) {
    const blob = await shareCard(opts);
    const text = `${opts.title} ${opts.stars ? "★".repeat(opts.stars) : ""} Practising my English pronunciation with ${MASCOT} 🦜 #SpeechRepairAssistant`;
    const file = new File([blob], "papagan-progress.png", { type: "image/png" });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], text }); onLog("native"); return; } catch (e) { if (e.name === "AbortError") return; }
    }
    // Fallback: show the card with download, copy and social links
    const url = URL.createObjectURL(blob), enc = encodeURIComponent(text);
    const dlg = document.createElement("dialog");
    dlg.className = "share-dialog";
    dlg.innerHTML = `<h3>Share your progress</h3>
      <img src="${url}" alt="Your progress card" class="share-img">
      <p class="muted small">The card shows only your level, streak and stars: no name, no recordings.</p>
      <div class="row">
        <a class="btn primary" href="${url}" download="papagan-progress.png" data-net="download">⬇ Download image</a>
        <button data-net="copy">Copy text</button>
        <a class="btn" target="_blank" rel="noopener" data-net="x" href="https://twitter.com/intent/tweet?text=${enc}">X</a>
        <a class="btn" target="_blank" rel="noopener" data-net="linkedin" href="https://www.linkedin.com/feed/?shareActive=true&text=${enc}">LinkedIn</a>
        <a class="btn" target="_blank" rel="noopener" data-net="whatsapp" href="https://wa.me/?text=${enc}">WhatsApp</a>
      </div>
      <p class="muted small">Instagram: download the image, then post it from the Instagram app.</p>
      <form method="dialog"><button class="primary">Close</button></form>`;
    document.body.appendChild(dlg);
    dlg.querySelectorAll("[data-net]").forEach((el) => el.addEventListener("click", () => {
      onLog(el.dataset.net);
      if (el.dataset.net === "copy") navigator.clipboard?.writeText(text).then(() => toast("Copied!"));
    }));
    dlg.addEventListener("close", () => { URL.revokeObjectURL(url); dlg.remove(); });
    dlg.showModal();
  }

  window.MOT = {
    MASCOT, BADGES, DAILY_GOAL, load, save, get progress() { return P; },
    sentenceScore, grade, mastery, levelOf, currentStreak, todayXp, attempt, modeUsed, lessonEnd, weakest, unlocked,
    mascot, starsHtml, ring, hudHtml, badgeChip, cheer, toast, confetti, share,
  };
})();
