# Segue

A browser teleprompter for rehearsing a talk. It tracks your speech against
your script word by word, shows which words you skipped, and when you drift,
skip a point, or fall behind the clock, it asks a language model to re-schedule
the remaining points — order and drops only, never new words. The next two
lines stay frozen.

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
starting with `*` is must-say), set the target length, and press Start. The
Missed zone lists script words the tracker saw you skip; chips show must-say
points as said, scheduled or at risk.

## Benchmark results

`npm run bench` replays five placeholder talks through four variants each
(tangent, skip, slow, reorder) and records, per scenario, whether the verified
schedule passed each check (budget, must-say, already-said, duplicate, drop),
the time from trigger to verified schedule, tokens per second, and the served
model.

> The table below comes from the earlier prose-rewrite mode and is stale.
> Re-run `npm run bench` after this change and refresh this section.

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

## Known limits

- **Latency is the model, not the app.** The scheduler call is small, but
  `auto` sometimes lands on a 20-35 s route. Setting `FIREWORKS_MODEL` in
  `.env` pins a faster one.
- **Speech-to-text is the floor on accuracy.** The page records the microphone
  in rolling 6-second windows and sends each to `/transcribe`, which forwards
  to Whisper on Fireworks (`FIREWORKS_ASR_MODEL`, default `whisper-v3`).
  Windows are deduplicated by overlap, but a misheard word still shows up as a
  missed word; the tracker cannot tell the two apart.
- **The model chooses order and drops only.** It never writes words, so it
  cannot invent facts — but it also cannot shorten or paraphrase a point to fit
  the clock; it drops optional points instead, and never a must-say point.
- **The repair path is covered by unit tests only.** Live traffic in the
  benchmark never failed a check.
- **Placeholder fixtures.** The five talks are written for the benchmark and
  marked PLACEHOLDER in their titles; the numbers describe those scripts.
- **Desktop Chrome only.** Speech input uses `webkitSpeechRecognition`, English
  only.
- **Pace measurement is crude**: spoken words over elapsed time, updated every
  second and on every final word; a long pause looks like a slow speaker.
- **Frozen lines are re-chosen on every accepted schedule** (the first two
  planned points). There is no history or scrollback.
- **No persistence.** Reloading the page loses the talk; there are no accounts,
  no recording, and no mobile support.

Built with AI coding assistance through Fireworks Nexus.
