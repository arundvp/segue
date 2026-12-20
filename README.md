# Segue

Segue follows the speaker. When they go off script it shows one bridge
sentence back to the next point. When they fall behind it shortens and drops
optional lines so the starred must-say points still fit.

## Try it online

Live preview: **https://segue-gua6.onrender.com**

Access code: fireworks.ai

Use desktop Chrome. The first load can take up to a minute while the free server wakes.

Enter the access code above. Segue keeps it for this browser session only,
and asks again in a new session.

## Results at a glance

Measured on 2026-12-19 across five placeholder talks written for the benchmark.
Full details: [results-live.md](results-live.md).

| Measure | Result |
| --- | --- |
| Model that answered | `deepseek-v4p1-flash-1214-ultrafast` (20 calls), `glm-5p3` (1), `glm-5p3-flash` (1) |
| Bridge responses passing `checkBridge` | 5/5 |
| Bridge total time | median 826 ms; slowest 908 ms |
| Catch-up scenarios applied | 2/5 |
| Time to applied catch-up | median 2049 ms; slowest 2079 ms |
| Catch-up candidate lines passing per-line checks | 58/295 (19.7%) |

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
    ledger --> screen["Prompter screen<br/>Reading column / Dropped / Activity"]
    screen --> session["Session controller"]
    session --> ledger
    session -->|"POST /plan<br/>x-access-code"| gate
  end
```

### Live screenshots

![Live and on script](docs/screenshots/03-live-on-script.png)

![Off script with a bridge card](docs/screenshots/04-off-script-bridge.png)

![Catch-up with a shortened line](docs/screenshots/05-catch-up-shortened.png)

![Earlier layout — live run with a real voice: the bridge appeared 3.0 s after the speaker drifted.](docs/screenshots/live-bridge.png)

Earlier layout: live run with a real voice, where the bridge appeared 3.0 s
after the speaker drifted.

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
default `whisper-v3`). Chrome recognition language defaults to `en-US`; override
it with `SPEECH_LANG` in `.env`. The session stops listening when the timer
reaches zero.

## How it works

- **Reading column and top band** (`index.html`, `src/ui-render.ts`): the
  current line and all upcoming planned lines are one vertical list in script
  order. Every line uses the same font, size, weight and column width, so a
  line never re-wraps when it becomes current. Lines are distinguished by
  colour: current white, next `#A8A49C`, later `#8E8A83`. A `4px` amber bar
  and small `Now` label mark the current line at a fixed top position. A
  fixed-height band above the column holds either the last-heard text clipped
  to two lines or the bridge card, so a bridge never moves the reading line.
  Advancing moves the column up over 350 ms ease-out while the leaving line
  fades; `prefers-reduced-motion` switches without animation. Shortened lines
  show `Shortened to fit · N words to M` directly above them, and dropped lines
  leave the column for the Dropped card in the right rail.
- **Pace** (`src/pace.ts`): measured over a rolling 20-second window after at
  least 10 words and 5 seconds. It is words heard divided by speaking time:
  gaps longer than 2 seconds between consecutive heard words count as 2
  seconds, and silence after the last word does not lower the pace. Pace is
  clamped to 60–300 wpm and drives the top-bar projection, must-say guard,
  catch-up trigger and caps, and restore check; time left remains real clock
  time. After 3 seconds without words the pill reads `Listening · paused`.
- **Tracker** (`src/aligner.ts`): a heard word matches when the edit distance is
  at most 1 for words of five letters or fewer and at most 2 for longer words.
  The position advances only when two of the last three heard words match
  consecutive script words and at least one is a non-common word; crossing
  into a later point needs both confirming words to be non-common. Numbers are
  canonicalised before comparison. Coverage counts words only while the
  tracker is inside that point; a point is credited at 70% and finished on two
  of its last three words, two non-common words of the next point, or 1.5 s of
  silence after credit. Going off script takes four non-common words in a row
  that match nothing in the window; common words neither count nor reset that
  run. While off script, matching is restricted to the displayed current line,
  so the current line does not change and a skip cannot happen during the
  drift.
- **Scheduler and catch-up** (`src/planner.ts`, `src/catchup*.ts`): plain code
  keeps script order and drops optional points from the end until the planned
  words fit. When the speaker is behind, plain code first applies that plan
  within 35% of the budget and gives each remaining line its own word cap.
  The model writes three parallel candidate sets; passing lines are accepted,
  failed lines keep their original text, and one repair call asks for the
  failed lines only. If the accepted set is still over budget, optional lines
  are dropped from the end. A 4-second timeout falls back to the plain-code
  schedule. The must-say guard reserves only words still to be said: remaining
  words for the line being read and zero for a credited line. Dropped lines
  are checked again before the talk can end; if a dropped line fits in the
  remaining time at the speaking pace, it is restored and the talk continues.
- **Bridge** (`src/planner.ts` + `server/`): once 1.5 s have passed since going
  off script and at least six tangent words are available, the model writes one
  sentence of at most 22 words connecting the tangent to the next point. It
  uses finalized tangent sentences if any, otherwise the stable interim words
  passed to the tracker, and never waits for a final result. New and retry
  bridge requests have their own 10-second cooldown and are not blocked by a
  re-plan or catch-up. One drift produces at most one shown bridge; a new
  bridge needs a new drift after the speaker has returned to the script.
  Reading the bridge aloud counts as reading the bridge, not as off-script
  speech or progress into the next line, and the next line is then expected
  from its first word. The card stays until three words of the next line are
  said. A bridge that arrives after the speaker returns is discarded. The verifier
  rejects too-long sentences, trailing dashes, new numbers or names, and
  sentences that repeat the next point; rejected bridges are logged in
  Activity, not shown as a banner. Time to first token and total time are
  logged for every call.

## Model settings

These values are read from the current code:

- **Endpoint:** `https://api.fireworks.ai/inference/v1/chat/completions`, called with streamed SSE (`server/index.ts`).
- **Model:** `"auto"` by default (`MODEL = 'auto'`; `FIREWORKS_MODEL` can override it).
- **`reasoning_effort`:** `"none"`. If the API returns HTTP 400, the client retries once with `"low"` and remembers that for the session (`src/planner.ts`).
- **`max_tokens`:** `120` for a bridge call; `60 * input.points.length + 100` for a catch-up call (`src/planner.ts`).
- **Parallel candidates:** `3` initial catch-up candidates requested in parallel (`src/catchup-run.ts`).
- **Repair call:** one follow-up call for failed lines only when at least one line failed verification; it uses the same `max_tokens` formula with only the failed points in `input.points` (`src/catchup-run.ts`).
- **Catch-up timeout:** `4000 ms` (`CATCH_UP_TIMEOUT_MS`); after that the plain-code plan is used and late results are discarded (`src/catchup-run.ts`, `src/session.ts`).
- **Bridge cooldown:** `10000 ms` between new or retry bridge requests (`BRIDGE_COOLDOWN_MS`, `src/session.ts`). One drift produces at most one shown bridge; a new bridge requires returning to the script and drifting again.
- **Catch-up cooldown:** `15000 ms` (`CATCH_UP_COOLDOWN_MS`) with a `5000 ms` minimum gap (`CATCH_UP_MIN_GAP_MS`, `src/session-base.ts`); a pace drop that makes the budget more than 15% smaller allows a re-plan after the minimum gap.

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
  a per-IP minute limit and a daily call cap; the preview access code is
  published above, while the Fireworks API key stays on the server. `/plan`
  forwards any prompt it is given.
- **Skipping a whole line can be treated as a tangent.** The tracker only jumps
  ahead after sustained matching of a later line (two consecutive non-common
  words); otherwise it goes off script and offers a bridge back to the pending
  line.
- **Placeholder fixtures.** The five talks are written for the benchmark and
  marked PLACEHOLDER in their titles.
- **No persistence.** Reloading the page loses the talk; there are no accounts,
  no recording, and no mobile support.

## AI assistance

All application code was written by Codex running through Fireworks Nexus. Claude (Anthropic) was used outside Nexus for idea research, the build specification, code review, the interface mockup, the prompts given to Codex and the demo script.
