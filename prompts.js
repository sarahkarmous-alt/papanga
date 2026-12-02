// Practice material. Four matched blocks (A-D), one block per feedback condition.
// Each block mixes the same difficulty features so blocks are comparable:
//   th-sounds, v/w contrast, final consonant clusters, word stress, and a polite-request phrase.
// "alts" are alternative phrasings shown in feedback (simpler / more natural options).
// Replace or extend these after your pilot; keep blocks balanced.

window.PROMPTS = {
  warmup: [
    { id: "W1", text: "Good morning, my name is Alex.", alts: ["Hi, I'm Alex."] },
    { id: "W2", text: "I would like a cup of tea, please.", alts: ["Could I have a tea, please?"] },
  ],
  A: [
    { id: "A1", text: "I think the third theatre is on the left.", alts: ["I believe the third theatre is on the left."] },
    { id: "A2", text: "We visited a very old village in winter.", alts: ["In winter we went to a very old village."] },
    { id: "A3", text: "She asked for the texts twice last month.", alts: ["Last month she asked for the texts two times."] },
    { id: "A4", text: "Could you possibly send me the report tomorrow?", alts: ["Would you mind sending me the report tomorrow?"] },
  ],
  B: [
    { id: "B1", text: "They thought these clothes were worth it.", alts: ["They believed the clothes were worth the price."] },
    { id: "B2", text: "Will the van arrive at seven or eleven?", alts: ["Is the van coming at seven or at eleven?"] },
    { id: "B3", text: "He finished the tasks and fixed the desks.", alts: ["He completed the tasks and repaired the desks."] },
    { id: "B4", text: "Would it be possible to change my appointment?", alts: ["Can I move my appointment, please?"] },
  ],
  C: [
    { id: "C1", text: "Thank you for the thoughtful birthday gift.", alts: ["Thanks a lot for the kind birthday present."] },
    { id: "C2", text: "The waiter was very worried about the weather.", alts: ["The waiter was anxious about the weather."] },
    { id: "C3", text: "The scientists tested the costs of the projects.", alts: ["The researchers checked how much the projects cost."] },
    { id: "C4", text: "I was wondering if you could help me with this form.", alts: ["Could you help me with this form, please?"] },
  ],
  D: [
    { id: "D1", text: "Both brothers think that math is worth learning.", alts: ["The two brothers believe math is worth studying."] },
    { id: "D2", text: "Victor wants to view the western valley.", alts: ["Victor would like to see the western valley."] },
    { id: "D3", text: "She lists the risks of the next exams.", alts: ["She names the risks of the coming exams."] },
    { id: "D4", text: "Do you mind if I open the window a little?", alts: ["Is it okay if I open the window a bit?"] },
  ],
  // Optional extra items offered after each block (behavioural "willingness to continue").
  extra: [
    { id: "X1", text: "The weather this weekend will be warmer than usual.", alts: ["It will be warmer than normal this weekend."] },
    { id: "X2", text: "I have three months left to finish my thesis.", alts: ["I need to finish my thesis in three months."] },
    { id: "X3", text: "Excuse me, which way is the library?", alts: ["Sorry, how do I get to the library?"] },
    { id: "X4", text: "Everything was fine until the last question.", alts: ["It all went well until the final question."] },
  ],
};

// Short articulation tips keyed by a pattern found in the word.
window.TIPS = [
  { re: /th/, tip: "'th': put the tip of your tongue lightly between your teeth and blow air." },
  { re: /^v|v/, tip: "'v': top teeth touch the lower lip, and your voice buzzes." },
  { re: /^w/, tip: "'w': round your lips like 'oo', with no teeth on the lip." },
  { re: /(sts|sks|xts|cts|sk|st)s?$/, tip: "Final consonants: say every sound at the end, slowly at first (t-s, k-s)." },
  { re: /ed$/, tip: "Past tense '-ed': often a short 't' or 'd' sound, not an extra syllable." },
];

// Lessons for free practice (the lesson map). "level" is the practice level shown to the learner.
// Blocks A-D are matched in difficulty (needed for the study), so they share the "Core" level.
window.LESSONS = [
  { key: "warmup", title: "Warm-up", focus: "Greetings and polite requests", level: "Starter", icon: "👋" },
  { key: "A", title: "Lesson 1 · Around town", focus: "th, v/w, final sounds, polite requests", level: "Core", icon: "🏙️" },
  { key: "B", title: "Lesson 2 · Plans and times", focus: "th, v/w, final sounds, polite requests", level: "Core", icon: "🕖" },
  { key: "C", title: "Lesson 3 · Thanks and favours", focus: "th, w, final clusters, polite requests", level: "Core", icon: "🎁" },
  { key: "D", title: "Lesson 4 · Everyday choices", focus: "th, v/w, final clusters, polite requests", level: "Core", icon: "🧭" },
  { key: "extra", title: "Challenge · Longer sentences", focus: "Longer sentences with mixed sounds", level: "Challenge", icon: "⚓", unlock: 2 },
];
