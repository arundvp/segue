# Segue

A browser teleprompter for rehearsing a talk. It listens to you speak, tracks
your script word by word, tolerates small mishearings, and shows the words you
skipped. The next two lines stay frozen. When you drift off script or fall
behind the clock, plain code re-schedules the remaining points — in your order,
dropping optional points from the end until the words fit — and a language
model can write one bridge sentence or shortened catch-up lines. Plain code
checks every model-written line before it is shown.

## Try it online

Live preview: **https://YOUR-SEGUE-URL.onrender.com** (replace this placeholder with the Render URL after the first deploy).

Enter the access code you were given. Segue keeps it for this browser session
only, and asks again in a new session.

## Documentation

- [Architecture](docs/ARCHITECTURE.md) — runtime, catch-up and bridge diagrams
- [How it works](docs/HOW-IT-WORKS.md) — tracker, must-say guard and verifier rules
- [How it was built](docs/HOW-IT-WAS-BUILT.md) — git timeline, method, live bugs and tests
- [Fireworks Nexus usage](docs/NEXUS.md) — build-time usage and measured runtime results
- [Screenshots](docs/SCREENSHOTS.md) — every live state with captions
- [Measured live results](results-live.md) — per-model counts and timings

### Runtime architecture

```mermaid
flowchart LR
  subgraph S["Server: Node + Express"]
    health["GET /healthz"]
    assets["dist/ static files"]
    gate["Access gate<br/>constant-time code check"] --> limits["In-memory limits<br/>30 calls/min per IP<br/>daily cap 500"]
    limits --> plan["POST /plan"]
    plan -->|"model: auto"| fireworks["Fireworks chat completions<br/>streamed SSE"]
    fireworks --> plan
  end
  subgraph B["Browser: desktop Chrome"]
    mic["Microphone"] --> speech["Chrome speech recognition<br/>interim + final results"]
    speech --> source["Speech source<br/>mic.ts"]
    source --> tracker["Tracker / aligner<br/>fuzzy match, 40-word window"]
    source --> coverage["Coverage counter<br/>current point words"]
    tracker --> ledger[("Ledger<br/>points, clock, pace, state")]
    coverage --> ledger
    ledger --> guard["Must-say guard<br/>reserve time for must-say"]
    ledger --> verifier["Verifier<br/>bridge + catch-up checks"]
    guard --> scheduler["Plain-code scheduler"]
    scheduler --> ledger
    ledger --> screen["Prompter screen<br/>Now / Next / Coming up / Activity"]
    screen --> session["Session controller"]
    session --> ledger
    session -->|"POST /plan<br/>x-access-code"| gate
  end
```

### Live screenshots

![Live and on script](docs/screenshots/03-live-on-script.png)

![Off script with a bridge card](docs/screenshots/04-off-script-bridge.png)

![Catch-up with a shortened line](docs/screenshots/05-catch-up-shortened.png)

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
npm run screenshots       # regenerates docs/screenshots and docs/SCREENSHOTS.md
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
  consecutive script words and at least one is a non-common word. Numbers are
  canonicalised before comparison. Coverage counts words only while the
  tracker is inside that point; a point is credited at 70% and finished on two
  of its last three words, two non-common words of the next point, or 1.5 s of
  silence after credit. Going off script takes four non-common words in a row
  that match nothing in the window; common words neither count nor reset that
  run.
- **Scheduler and catch-up** (`src/planner.ts`, `src/catchup*.ts`): plain code
  keeps script order and drops optional points from the end until the planned
  words fit. When the speaker is behind, plain code first applies that plan
  within 35% of the budget and gives each remaining line its own word cap.
  The model writes three parallel candidate sets; passing lines are accepted,
  failed lines keep their original text, and one repair call asks for the
  failed lines only. If the accepted set is still over budget, optional lines
  are dropped from the end. A 4-second timeout falls back to the plain-code
  schedule.
- **Bridge** (`src/planner.ts` + `server/`): once 1.5 s have passed since going
  off script and at least six tangent words are available, the model writes one
  sentence of at most 22 words connecting the tangent to the next point. It
  uses finalized tangent sentences if any, otherwise the stable interim words
  passed to the tracker, and never waits for a final result. New and retry
  bridge requests have their own 10-second cooldown and are not blocked by a
  re-plan or catch-up.
  The card stays until three words of the next line are said; it does not
  expire, and a replacement needs at least 12 new off-script words (at most
  twice per drift). A bridge that arrives after the speaker returns is
  discarded. The verifier
  rejects too-long sentences, trailing dashes, new numbers or names, and
  sentences that repeat the next point; rejected bridges are logged in
  Activity, not shown as a banner. Time to first token and total time are
  logged for every call.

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
scheduling is code; the benchmark's live catch-up and bridge measurements are
recorded in [`results-live.md`](results-live.md).

## Known limits

- **Speech recognition sets the ceiling.** Chrome's recognizer is used by
  default; Whisper is available but adds a Fireworks call per window and a
  second or two of lag. A misheard word still shows up as a missed word.
  Whisper needs an account whose plan includes `/audio/transcriptions`: the
  Nexus plan key used for development answers 403 "This endpoint is not
  included", so the setting is present but unusable there.
- **The model writes text only.** It writes bridge sentences and catch-up
  lines within caps supplied by plain code; plain code decides whether a
  rewrite is shown. If no catch-up line passes, optional points are dropped
  to fit the time.
- **A bridge or rewrite can be rejected.** The verifier reports the specific
  reason in Activity and keeps the original script on screen.
- **The server holds your key.** A public deployment is gated by `ACCESS_CODE`,
  a per-IP minute limit and a daily call cap; keep the access code private.
  `/plan` forwards any prompt it is given.
- **Placeholder fixtures.** The five talks are written for the benchmark and
  marked PLACEHOLDER in their titles.
- **No persistence.** Reloading the page loses the talk; there are no accounts,
  no recording, and no mobile support.

Built with AI coding assistance through Fireworks Nexus.
