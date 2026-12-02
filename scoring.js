/* Word scoring in the browser: an exact port of backend/scoring.py (align, normalise, fluency),
   including Python difflib.SequenceMatcher (autojunk=False), so results match the laptop version.
   Difference: the browser Whisper gives no word probabilities, so "unclear" (low_conf) is never used;
   words are only "ok", "missed" or "substituted". */
(() => {
  "use strict";
  const LONG_PAUSE_S = 0.6, SILENT_PAUSE_S = 0.25;
  // Python's round(): exact ties go to the even neighbour (JS Math.round always goes up).
  function pyRound(x, d = 0) {
    const f = 10 ** d, m = x * f, fl = Math.floor(m);
    if (m - fl === 0.5 && (fl + 0.5) / f === x) return (fl % 2 === 0 ? fl : fl + 1) / f;
    return Math.round(m) / f;
  }

  function normalise(text) {
    text = String(text || "").toLowerCase().replace(/’/g, "'");
    text = text.replace(/[^a-z0-9' ]+/g, " ");
    return text.split(/\s+/).filter(Boolean);
  }
  function syllables(word) {
    const w = word.toLowerCase().replace(/[^a-z]/g, "");
    if (!w) return 0;
    let n = (w.match(/[aeiouy]+/g) || []).length;
    if (w.endsWith("e") && !(w.endsWith("le") || w.endsWith("ee")) && n > 1) n -= 1;
    return Math.max(n, 1);
  }

  // difflib.SequenceMatcher(a, b, autojunk=False) -> get_opcodes()
  function opcodes(a, b) {
    const b2j = new Map();
    b.forEach((x, i) => { if (!b2j.has(x)) b2j.set(x, []); b2j.get(x).push(i); });
    function longest(alo, ahi, blo, bhi) {
      let besti = alo, bestj = blo, bestsize = 0, j2len = new Map();
      for (let i = alo; i < ahi; i++) {
        const nj = new Map();
        for (const j of b2j.get(a[i]) || []) {
          if (j < blo) continue;
          if (j >= bhi) break;
          const k = (j2len.get(j - 1) || 0) + 1;
          nj.set(j, k);
          if (k > bestsize) { besti = i - k + 1; bestj = j - k + 1; bestsize = k; }
        }
        j2len = nj;
      }
      while (besti > alo && bestj > blo && a[besti - 1] === b[bestj - 1]) { besti--; bestj--; bestsize++; }
      while (besti + bestsize < ahi && bestj + bestsize < bhi && a[besti + bestsize] === b[bestj + bestsize]) bestsize++;
      return [besti, bestj, bestsize];
    }
    const queue = [[0, a.length, 0, b.length]], blocks = [];
    while (queue.length) {
      const [alo, ahi, blo, bhi] = queue.pop();
      const [i, j, k] = longest(alo, ahi, blo, bhi);
      if (k) {
        blocks.push([i, j, k]);
        if (alo < i && blo < j) queue.push([alo, i, blo, j]);
        if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
      }
    }
    blocks.sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2]);
    const merged = [];
    let [i1, j1, k1] = [0, 0, 0];
    for (const [i2, j2, k2] of blocks) {
      if (i1 + k1 === i2 && j1 + k1 === j2) k1 += k2;
      else { if (k1) merged.push([i1, j1, k1]); [i1, j1, k1] = [i2, j2, k2]; }
    }
    if (k1) merged.push([i1, j1, k1]);
    merged.push([a.length, b.length, 0]);
    const ops = [];
    let i = 0, j = 0;
    for (const [ai, bj, size] of merged) {
      let tag = "";
      if (i < ai && j < bj) tag = "replace";
      else if (i < ai) tag = "delete";
      else if (j < bj) tag = "insert";
      if (tag) ops.push([tag, i, ai, j, bj]);
      i = ai + size; j = bj + size;
      if (size) ops.push(["equal", ai, i, bj, j]);
    }
    return ops;
  }

  function fluency(rec) {
    if (!rec.length) return { articulation_rate: 0, speech_rate_sps: 0, silent_pauses: 0, pause_ratio: 0, mean_length_of_run: 0 };
    const span = Math.max(rec[rec.length - 1].end - rec[0].start, 0.1);
    const phon = rec.reduce((s, r) => s + Math.max(r.end - r.start, 0), 0) || 0.1;
    const syl = rec.reduce((s, r) => s + normalise(r.word).reduce((t, w) => t + syllables(w), 0), 0);
    const gaps = rec.slice(1).map((b, k) => b.start - rec[k].end);
    const pauses = gaps.filter((g) => g >= SILENT_PAUSE_S);
    const nWords = rec.reduce((s, r) => s + normalise(r.word).length, 0);
    const r2 = (x, d) => pyRound(x, d);
    return { articulation_rate: r2(syl / phon, 2), speech_rate_sps: r2(syl / span, 2), silent_pauses: pauses.length,
             pause_ratio: r2(pauses.reduce((s, p) => s + p, 0) / span, 3), mean_length_of_run: r2(nWords / (pauses.length + 1), 2) };
  }

  // recognised: [{word, start, end, prob}] in time order
  function align(targetText, recognised, durationS, engine) {
    const target = normalise(targetText);
    const heardTokens = [];
    for (const rw of recognised) for (const tok of normalise(rw.word)) heardTokens.push([tok, rw]);
    const heard = heardTokens.map((t) => t[0]);
    const words = [], inserted = [];
    const r3 = (x) => pyRound(x, 3);
    for (const [op, i1, i2, j1, j2] of opcodes(target, heard)) {
      if (op === "equal") {
        for (let k = 0; k < i2 - i1; k++) {
          const [tok, rw] = heardTokens[j1 + k];
          words.push({ target: target[i1 + k], heard: tok, status: rw.prob != null && rw.prob < 0.55 ? "low_conf" : "ok", prob: rw.prob != null ? r3(rw.prob) : null });
        }
      } else if (op === "replace") {
        const nT = i2 - i1, nH = j2 - j1;
        for (let k = 0; k < nT; k++) {
          if (k < nH) { const [tok, rw] = heardTokens[j1 + k]; words.push({ target: target[i1 + k], heard: tok, status: "substituted", prob: rw.prob != null ? r3(rw.prob) : null }); }
          else words.push({ target: target[i1 + k], heard: null, status: "missed", prob: null });
        }
        inserted.push(...heard.slice(j1 + nT, j2));
      } else if (op === "delete") {
        for (let k = i1; k < i2; k++) words.push({ target: target[k], heard: null, status: "missed", prob: null });
      } else if (op === "insert") {
        inserted.push(...heard.slice(j1, j2));
      }
    }
    const ok = words.filter((w) => w.status === "ok").length;
    const accuracy = words.length ? ok / words.length : 0;
    let pauses = 0;
    for (let k = 1; k < recognised.length; k++) if (recognised[k].start - recognised[k - 1].end > LONG_PAUSE_S) pauses++;
    const rate = recognised.length ? heard.length / Math.max(recognised[recognised.length - 1].end - recognised[0].start, 0.1) * 60 : 0;
    return {
      transcript: recognised.map((r) => r.word.trim()).join(" "), words, inserted,
      accuracy: r3(accuracy), speech_rate_wpm: pyRound(rate, 1), long_pauses: pauses,
      duration_s: pyRound(durationS, 2), engine,
      flagged: words.filter((w) => w.status !== "ok").map((w) => w.target), fluency: fluency(recognised),
    };
  }

  const API = { normalise, syllables, opcodes, fluency, align };
  if (typeof module !== "undefined") module.exports = API; else window.SCORING = API;
})();
