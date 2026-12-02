// Standard questionnaires used in the study. Wording follows the published instruments.
//   SUS: Brooke (1996), "SUS: a quick and dirty usability scale". 10 items, 1-5.
//   Raw NASA-TLX: Hart & Staveland (1988); Hart (2006) for the unweighted "raw" version.
//     6 subscales, 0-100 in steps of 5 (21 points). Higher = more workload on every scale
//     (Performance is anchored Perfect -> Failure, so it is NOT reversed).

window.Q = {
  BACKGROUND: [
    { key: "age", q: "Age range", options: ["18-24", "25-34", "35-44", "45+", "Prefer not to say"] },
    { key: "l1", q: "First language (language family is enough, e.g. Arabic, Turkish, Chinese)", text: true },
    { key: "cefr", q: "How would you rate your spoken English?",
      options: ["A2 basic", "B1 intermediate", "B2 upper-intermediate", "C1 advanced", "C2 proficient"] },
    { key: "years", q: "Years learning English", options: ["<3", "3-6", "7-10", ">10"] },
    { key: "apps", q: "Have you used a speaking or pronunciation app before?", options: ["Never", "A few times", "Regularly"] },
  ],

  TLX: [
    ["tlx_mental", "Mental demand", "How mentally demanding was this block?", "Very low", "Very high"],
    ["tlx_physical", "Physical demand", "How physically demanding was this block?", "Very low", "Very high"],
    ["tlx_temporal", "Temporal demand", "How hurried or rushed was the pace?", "Very low", "Very high"],
    ["tlx_performance", "Performance", "How successful were you in doing what you were asked?", "Perfect", "Failure"],
    ["tlx_effort", "Effort", "How hard did you have to work to reach your level of performance?", "Very low", "Very high"],
    ["tlx_frustration", "Frustration", "How insecure, discouraged, irritated, stressed or annoyed were you?", "Very low", "Very high"],
  ],

  SUS: [
    "I think that I would like to use this system frequently.",
    "I found the system unnecessarily complex.",
    "I thought the system was easy to use.",
    "I think that I would need the support of a technical person to be able to use this system.",
    "I found the various functions in this system were well integrated.",
    "I thought there was too much inconsistency in this system.",
    "I would imagine that most people would learn to use this system very quickly.",
    "I found the system very cumbersome to use.",
    "I felt very confident using the system.",
    "I needed to learn a lot of things before I could get going with this system.",
  ],

  OPEN: [
    ["open_best", "Which feedback mode did you like most, and why?"],
    ["open_worst", "Was there a moment when the feedback felt uncomfortable or unhelpful? What happened?"],
    ["open_change", "What one change would make this tool more useful for you?"],
  ],

  MODES: [
    ["rank_immediate", "Immediate feedback (after every sentence)"],
    ["rank_delayed", "Delayed feedback (at the end of the block)"],
    ["rank_on_demand", "Feedback on request (say “help”)"],
    ["rank_none", "No feedback"],
  ],
};

// SUS score: odd items (positive) contribute (x - 1), even items (negative) contribute (5 - x); sum x 2.5.
window.Q.susScore = (answers) => {
  let s = 0;
  for (let i = 1; i <= 10; i++) {
    const x = Number(answers[`sus${i}`]);
    s += i % 2 === 1 ? x - 1 : 5 - x;
  }
  return s * 2.5;
};

window.Q.html = {
  radios(name, values, labels) {
    return `<div class="likert">${values.map((v, i) =>
      `<label><input type="radio" name="${name}" value="${v}" required>${labels ? labels[i] : v}</label>`).join("")}</div>`;
  },
  background() {
    return Q.BACKGROUND.map((b) => `<fieldset><legend>${b.q}</legend>${b.text
      ? `<input name="${b.key}" maxlength="40" autocomplete="off">`
      : Q.html.radios(b.key, b.options, b.options)}</fieldset>`).join("");
  },
  tlx() {
    // 21-point scale (0..100 in steps of 5). Ticks drawn as small radios so no default value exists.
    const vals = Array.from({ length: 21 }, (_, i) => i * 5);
    return `<h3>Workload in this block (NASA-TLX)</h3>` + Q.TLX.map(([k, name, q, lo, hi]) => `
      <fieldset class="tlx"><legend><b>${name}</b>: ${q}</legend>
        <div class="tlx-row"><span class="muted small">${lo}</span>
        <div class="tlx-scale">${vals.map((v) =>
          `<label title="${v}"><input type="radio" name="${k}" value="${v}" required aria-label="${name} ${v}"></label>`).join("")}</div>
        <span class="muted small">${hi}</span></div>
      </fieldset>`).join("");
  },
  sus() {
    return `<h3>About the whole system (SUS)</h3>` + Q.SUS.map((q, i) => `
      <fieldset><legend>${i + 1}. ${q}</legend>${Q.html.radios(`sus${i + 1}`, [1, 2, 3, 4, 5])}
      <span class="muted small">1 = strongly disagree, 5 = strongly agree</span></fieldset>`).join("");
  },
  ranking() {
    return `<h3>Rank the four modes (1 = liked most, 4 = liked least). Use each number once.</h3>` +
      Q.MODES.map(([k, label]) => `<label>${label}
        <select name="${k}" required><option value="">–</option>${[1, 2, 3, 4].map((v) => `<option>${v}</option>`).join("")}</select>
      </label>`).join("");
  },
  open() {
    return `<h3>Your comments (optional; please do not include names)</h3>` + Q.OPEN.map(([k, q]) =>
      `<label>${q}<br><textarea name="${k}" rows="2" maxlength="600"></textarea></label>`).join("");
  },
};
