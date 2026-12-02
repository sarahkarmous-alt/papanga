# Participant web version (study only)

A web page participants open in **Chrome or Edge**: no installation. It runs the **study session only**
(consent → room check → warm-up → 4 blocks in Latin-square order → questionnaires → SUS), with
**Whisper running inside the browser**. Audio never leaves the participant's computer. At the end the page
downloads **`<code>.jsonl`**, and the participant emails it to you. Your analysis scripts read it unchanged.

| File | Role |
|---|---|
| `participant.js` | **Edit first:** your contact email (`STUDY.contact`). Locks the app to study mode, consent, results download |
| `browser-shim.js` | Replaces the Python server inside the browser (speech recognition, scoring, log) |
| `scoring.js` | Exact JavaScript port of `backend/scoring.py` (tested identical on 600 cases) |
| `app.js`, `prompts.js`, `questionnaires.js`, `motivation.js`, `img/` | Same files as `frontend/` (run `update_from_frontend.sh` after changing them) |

## 1. Test it yourself first (in WSL)

```bash
cd participant-web
python3 -m http.server 8080
```
Open **http://localhost:8080** in Chrome: the first visit downloads the speech model (~80 MB).
- Test mode, without the model: **http://localhost:8080/?mock=1**
- Use your own test code (e.g. T99), and don't add that file to `logs/`.

## 2. Publish it on GitHub Pages (free, ~5 minutes)

1. Sign in at github.com → **New repository** → name it e.g. `speech-study` → **Public** → Create.
2. **Add file → Upload files** → drag **everything inside this folder** (including the `img` folder) → **Commit changes**.
3. **Settings → Pages** → Source: **Deploy from a branch** → Branch **main**, folder **/ (root)** → **Save**.
4. After about a minute the link is **https://YOUR-USERNAME.github.io/speech-study/**. Open it once yourself to check.

The repository contains only the app code, no participant data.

## 3. Message to participants (edit and send)

> Hi! Thank you for helping with our CS 449 study. It takes about 25–30 minutes.
> 1. Open this link on a **laptop** in **Chrome or Edge**: https://YOUR-USERNAME.github.io/speech-study/
> 2. Use **headphones** and a **quiet room**.
> 3. Your participant code is **P0X**. Enter it when asked.
> 4. At the end, the page saves a file called **P0X.jsonl**. Please email it to us.
> If anything goes wrong, use the **"Save my results so far"** button at the bottom right and send that file.

**Give every participant a different code** (P01, P02, …). The code decides the condition order (Latin square).

## 4. When the files arrive

Save each `P0X.jsonl` into the project's `logs/` folder, then run the usual analysis:
```bash
python study/logs_to_table.py logs -o study/results.csv
python study/analyze.py study/results.csv --out study/paper
```

## Differences from the laptop version (say this in the report)

- **Recogniser:** Whisper **base.en** in the browser (Transformers.js), not small.en on the laptop. It is slightly less accurate,
  and the same for every web participant. Add `?model=tiny` for very slow computers, but then use it for everyone.
- **No "unclear" words:** the browser recogniser gives no word confidence, so words are only "ok", "not heard" or "heard differently".
- **Unsupervised, remote study:** no think-aloud, and room and microphone vary. The quality prompts and the room check help,
  but report it as a remote study. **Don't mix laptop and web participants in one analysis.**
- **Model voice:** the browser's own voice (no natural voice service).
