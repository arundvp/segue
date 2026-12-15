# Segue

A browser teleprompter that rewrites the unspoken part of a talk after each
sentence the speaker says. It tracks the script against speech, and when the
speaker drifts, skips a point, or falls behind the clock, it asks a language
model for a rewrite of what comes next. A plain-code verifier decides whether a
rewrite may be shown; the next two lines stay frozen.

## Run it

```bash
git clone https://github.com/arundvp/segue.git
cd segue
npm install
cp .env.example .env      # then put a Fireworks key in .env
npm test                  # all tests pass without any API key
npm run dev               # starts the server and the page
npm run bench             # runs the replay benchmark (needs the key)
```

Open http://localhost:5173 in desktop Chrome, paste bullet points (a line
starting with `*` is must-say), set the target length, add two or three
sentences in your own voice, and press Start.

## Benchmark results

`npm run bench` replays five placeholder talks through four variants each
(tangent, skip, slow, reorder), asks for a rewrite at the first real trigger,
and records whether the verified plan passed each check, how long the rewrite
took, the tokens per second, and the model that served it.

| Scenario | Budget | Must-say | Said | Bridge | Sentence | Drop | ms | tok/s | Served model |
| --- | --- | --- | --- | --- | --- | --- | ---: | ---: | --- |
| talk-1/tangent | pass | pass | pass | pass | pass | pass | 7718 | 880.4 | `deepseek-v4p1-flash-1017-ultrafast` |
| talk-1/skip | pass | pass | pass | pass | pass | pass | 13886 | 234.7 | `glm-5p3` |
| talk-1/slow | pass | pass | pass | pass | pass | pass | 32566 | 276.5 | `glm-5p3` |
| talk-1/reorder | pass | pass | pass | pass | pass | pass | 15574 | 133.1 | `glm-5p3` |
| talk-2/tangent | pass | pass | pass | pass | pass | pass | 21094 | 230 | `glm-5p3` |
| talk-2/skip | pass | pass | pass | pass | pass | pass | 7276 | 853.4 | `deepseek-v4p1-flash-1017-ultrafast` |
| talk-2/slow | pass | pass | pass | pass | pass | pass | 36540 | 122.3 | `glm-5p3` |
| talk-2/reorder | pass | pass | pass | pass | pass | pass | 22109 | 321.2 | `deepseek-v4p1-flash-1017` |
| talk-3/tangent | pass | pass | pass | pass | pass | pass | 7010 | 810.8 | `deepseek-v4p1-flash-1017-ultrafast` |
| talk-3/skip | pass | pass | pass | pass | pass | pass | 6347 | 874 | `deepseek-v4p1-flash-1017-ultrafast` |
| talk-3/slow | pass | pass | pass | pass | pass | pass | 25729 | 477.4 | `deepseek-v4p1-flash-1017-ultrafast` |
| talk-3/reorder | pass | pass | pass | pass | pass | pass | 5249 | 789.5 | `deepseek-v4p1-flash-1017-ultrafast` |
| talk-4/tangent | pass | pass | pass | pass | pass | pass | 11164 | 502.7 | `deepseek-v4p1-flash-1017-ultrafast` |
| talk-4/skip | pass | pass | pass | pass | pass | pass | 11214 | 540.5 | `deepseek-v4p1-flash-1017-ultrafast` |
| talk-4/slow | pass | pass | pass | pass | pass | pass | 10260 | 973.4 | `deepseek-v4p1-flash-1017-ultrafast` |
| talk-4/reorder | pass | pass | pass | pass | pass | pass | 16447 | 205 | `deepseek-v4p1-flash-1017-ultrafast` |
| talk-5/tangent | pass | pass | pass | pass | pass | pass | 8735 | 582.7 | `glm-5p3` |
| talk-5/skip | pass | pass | pass | pass | pass | pass | 6994 | 759.7 | `deepseek-v4p1-flash-1017-ultrafast` |
| talk-5/slow | pass | pass | pass | pass | pass | pass | 16646 | 566.4 | `deepseek-v4p1-flash-1017-ultrafast` |
| talk-5/reorder | pass | pass | pass | pass | pass | pass | 15473 | 325.6 | `glm-5p3` |

All 20 scenarios passed all six checks, and none fell back to the current plan.
Time from trigger to verified rewrite ranged from 5.2 s to 36.5 s, median 12.6 s.

## Known limits

- **Latency is the main risk.** The benchmark's slowest rewrite took
  36.5 s; a speaker talks through several sentences in that time. The verifier
  keeps a late answer from corrupting the plan, but it cannot make the speaker
  wait. `auto` sometimes lands on a 20-35 s route; setting `FIREWORKS_MODEL` in
  `.env` pins a faster one.
- **Tokens per second is not words per second.** `auto` routed calls across
  `deepseek-v4p1-flash-1017-ultrafast`, `glm-5p3`, `deepseek-v4p1-flash-1017`. The routed DeepSeek models emit reasoning tokens that never
  appear in the plan, so `outputTokens` (and the tok/s column) counts those:
  plans of roughly 500 visible words reported up to ~10,000 completion tokens,
  implying 800+ tokens per second.
- **The repair path was never exercised by live traffic.** All 60 candidates
  passed all six checks, so the repair call and the keep-current-plan fallback
  are covered by unit tests only.
- **Placeholder fixtures.** The five talks are written for the benchmark and
  marked PLACEHOLDER in their titles; the numbers describe those scripts, not
  your own.
- **After the target time the budget is zero**, so no rewrite can pass and the
  page shows `TIME UP`; the last good plan stays on screen.
- **Common words are ignored across point boundaries** when aligning, so "the"
  or "we" cannot fake a skip; inside a point they still count as progress.
- **Plans can invent specifics.** The prompt now forbids new names, numbers,
  quotes and events, but the six checks cannot test truth; when the budget is
  much larger than your points, the model may still stretch them. Longer,
  concrete bullet points produce better plans than one-liners.
- **Desktop Chrome only.** Speech input uses `webkitSpeechRecognition`, English
  only. Only final results are used, so alignment lags the speaker by a phrase.
- **Pace measurement is crude**: spoken words over elapsed time, updated every
  second and on every final word; a long pause looks like a slow speaker.
- **Frozen lines are re-chosen on every accepted rewrite** (the first two
  non-drop lines of that plan). There is no history or scrollback.
- **No persistence.** Reloading the page loses the talk; there are no accounts,
  no recording, and no mobile support.

Built with AI coding assistance through Fireworks Nexus.
