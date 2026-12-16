# Segue

A browser teleprompter for rehearsing a talk. It listens to you speak, tracks
your script word by word, tolerates small mishearings, and shows the words you
skipped. The next two lines stay frozen. When you drift off script or fall
behind the clock, plain code re-schedules the remaining points — in your order,
dropping optional points from the end until the words fit — and a language
model writes at most one bridge sentence to carry you back.

## Try it online

Live preview: **https://YOUR-SEGUE-URL.onrender.com** (replace this placeholder with the Render URL after the first deploy).

Enter the access code you were given. Segue keeps it for this browser session
only, and asks again in a new session.

## Run it

```bash
git clone https://github.com/arundvp/segue.git
cd segue
npm install
cp .env.example .env      # then put a Fireworks key in .env
npm test                  # all tests pass without any API key
npm run dev               # starts the server and the page
npm run build             # writes the production page to dist/
npm start                 # one server for dist/ and the API
npm run bench             # replay benchmark (no key needed)
```

Set `ACCESS_CODE` and `FIREWORKS_API_KEY` for a public deployment. With
`NODE_ENV=production`, `npm start` serves `dist/` and the API on `PORT`
(default `8787`), binds to `0.0.0.0`, requires the access code on API routes,
and disables `/transcribe` and `/ws` unless `ENABLE_TRANSCRIBE` or
`ENABLE_WS` is set to `true`. Locally it binds to `127.0.0.1`.

Open http://localhost:5173 in Chrome, paste bullet points (a line starting with
`*` is must-say), set the target length, and press Start. Speech input uses
Chrome's recognizer by default; set `SPEECH_SOURCE=whisper` in `.env` to send
rolling audio windows to Whisper on Fireworks instead (`FIREWORKS_ASR_MODEL`,
default `whisper-v3`). Chrome recognition language defaults to `en-IN`; override
it with `SPEECH_LANG` in `.env`. The session stops listening when the timer
reaches zero.

## How it works

- **Tracker** (`src/aligner.ts`): a heard word matches when the edit distance is
  at most 1 for words of five letters or fewer and at most 2 for longer words.
  The position advances only when two of the last three heard words match
  consecutive script words; a stray word can never jump it. A point counts as
  said at 70% of its words, and every skipped script word is listed in Missed.
- **Scheduler** (`src/planner.ts`): plain code. Script order is kept; optional
  points are dropped from the end until the planned words fit the budget.
- **Bridge** (`src/planner.ts` + `server/`): after three seconds off script, the
  model writes one sentence of at most 22 words connecting the last spoken line
  to the next point. It is rejected if it contains a number or a name that is
  not in the script or the spoken text. Time to first token and total time are
  logged for every call. Measured over 20 calls: median 1.9 s to first token,
  slowest 3.9 s, all 20 served by the ultra-fast route.

## Benchmark results

`npm run bench` replays five placeholder talks through four variants each
(tangent, skip, slow, reorder) and checks the deterministic schedule against
five checks: budget, must-say, already-said, duplicate, drop.

| Scenario | Budget | Must-say | Said | Duplicate | Drop | ms |
| --- | --- | --- | --- | --- | --- | ---: |
| talk-1/tangent | pass | pass | pass | pass | pass | 0 |
| talk-1/skip | pass | pass | pass | pass | pass | 0 |
| talk-1/slow | pass | pass | pass | pass | pass | 0 |
| talk-1/reorder | pass | pass | pass | pass | pass | 0 |
| talk-2/tangent | pass | pass | pass | pass | pass | 0 |
| talk-2/skip | pass | pass | pass | pass | pass | 0 |
| talk-2/slow | pass | pass | pass | pass | pass | 0 |
| talk-2/reorder | pass | pass | pass | pass | pass | 0 |
| talk-3/tangent | pass | pass | pass | pass | pass | 0 |
| talk-3/skip | pass | pass | pass | pass | pass | 0 |
| talk-3/slow | pass | pass | pass | pass | pass | 0 |
| talk-3/reorder | pass | pass | pass | pass | pass | 0 |
| talk-4/tangent | pass | pass | pass | pass | pass | 0 |
| talk-4/skip | pass | pass | pass | pass | pass | 0 |
| talk-4/slow | pass | pass | pass | pass | pass | 0 |
| talk-4/reorder | pass | pass | pass | pass | pass | 0 |
| talk-5/tangent | pass | pass | pass | pass | pass | 0 |
| talk-5/skip | pass | pass | pass | pass | pass | 0 |
| talk-5/slow | pass | pass | pass | pass | pass | 0 |
| talk-5/reorder | pass | pass | pass | pass | pass | 0 |

All 20 scenarios pass every check. Time to a scheduled plan is 0 ms because
scheduling is code; the benchmark does not exercise the bridge call, which
needs a key.

## Known limits

- **Speech recognition sets the ceiling.** Chrome's recognizer is used by
  default; Whisper is available but adds a Fireworks call per window and a
  second or two of lag. A misheard word still shows up as a missed word.
  Whisper needs an account whose plan includes `/audio/transcriptions`: the
  Nexus plan key used for development answers 403 "This endpoint is not
  included", so the setting is present but unusable there.
- **The model writes only the bridge.** It cannot rewrite content, so a point
  that is too long for the clock is dropped, never shortened.
- **A bridge can be rejected.** Numbers and names not present in the script or
  the speech fail verification, and the page shows why.
- **The server holds your key.** A public deployment is gated by `ACCESS_CODE`,
  a per-IP minute limit and a daily call cap; keep the access code private.
  `/plan` forwards any prompt it is given.
- **Placeholder fixtures.** The five talks are written for the benchmark and
  marked PLACEHOLDER in their titles.
- **No persistence.** Reloading the page loses the talk; there are no accounts,
  no recording, and no mobile support.

Built with AI coding assistance through Fireworks Nexus.
