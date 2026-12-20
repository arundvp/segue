# How it was built

## Timeline from git history

- **2026-12-14** — `cb7967c` project setup with Vite, TypeScript, Vitest and CI; `fd5665c` ledger as the single source of truth; `aa6aed1` six-check verifier; `0860c98` sliding-window aligner; `a222cdd` Express `/plan` streaming route; `115f8b7` planner with parallel candidates; `a97a788` replay benchmark; `5b66466` prompter page; `1c9995f` fuzzy aligner; `12ca84e` plain-code schedule; `b8d4672` verified bridge sentence; `b58c2f8` integration suite over all fixtures.
- **2026-12-15** — `445553d` keep Chrome speech updates flowing after revisions; `81ddb1b` harden recognizer restarts, watchdog and mic status; `aa30c3d` track Chrome transcripts as one global final-then-interim sequence; `c3cc0f3` hold back the last interim word until followed or finalized; `ef483a3` match numbers, credit final sentences and list missed must-say points; `4d33431` add catch-up trigger and Cut 60 seconds; `a84f696` add catch-up rewrites, verifier, candidate selection and benchmark; `3aa5f57` allow full-length catch-up lines, accept `without` negation and repair failed candidates; `425097d` measure pace before catch-up, replan on pace drops and guard must-say points; `122c981` measure rolling pace, add sentence quality and timeout fallback, match original wording.
- **2026-12-16** — `aca9d4d` reskin as a dark stage prompter; `81da105` add production hosting, access gate and call limits; `3ac72cb` refine bridge, cut, dropped-line, end-state and live layout behavior; `b26c74d` install dev dependencies for production builds; `c77a7e7` limit model reasoning and output for bridge and catch-up calls; `0409096` move catch-up budgeting into code, add per-line caps, and accept partial verified rewrites; `96d55fa` count only non-common misses, request bridges 1.5 s after going off script with their own cooldown, and manage bridge card lifetime; `a8f4c50` stop end-of-script bridge requests and sort Activity by timestamp; `93a7a97` build bridge prompts from interim tangent words when no final result exists and log drift-to-show timing; `87e074e` keep one bridge per drift, allow at most one replacement after 12 new off-script words, and treat Chrome no-speech as quiet waiting with banners above the top bar; `fd23e01` record bridge and silence fixes in timeline; `b5a098f` update live benchmark results after per-line caps; `74237f2` update submission README and Nexus documentation; `0796d17` restore Nexus build-time history and clarify microphone setup errors; `5c34eb1` keep dropped points out of the active plan and in sync with Activity and finish counts.
- **2026-12-17** — `7f49530` allow catch-up to shorten an unstarted Next line; `5ecf503` fix the finish summary for dropped shortened lines; `c8d535d` redesign the live prompter as a single reading column; `2ec4c49` keep Must say and Dropped rail cards fully visible; `c95778e` measure pace from speaking time instead of silence; `30bdd58` default speech recognition language to en-US.
- **2026-12-19** — `9cda9ea` keep live reading stable across plan changes and bridges; `92e32db` keep dropped lines restorable when the talk reaches the end.

## Method

The work followed a spec-first loop: write the behaviour down, add the failing
test for that behaviour, then make one small commit for the step. The git
history keeps those steps visible, including the early `Step 1` through
`Step 10` commits. After the first live microphone run, fixes were driven by
what the real Chrome recognizer did rather than by assumptions in unit tests.
The same pattern continued through the interface pass: each visual or state
fix was covered by a test or a browser check before the next one.

## Three bugs found by live microphone testing

1. **Chrome recognition stopped after about 90 seconds with no on-screen
   error.** The session silently stopped producing words. `81ddb1b` hardened
   the recognizer with delayed restarts, exponential backoff up to 5 seconds, an
   8-second watchdog, and visible status/error reporting.
2. **Interim revisions produced doubled and reordered words.** Chrome moved
   words between its interim results, producing output such as
   `hello hello how are hello how are you you`. `aa30c3d` changed the Chrome
   source to track one global final-then-interim sequence instead of tracking
   each result separately.
3. **The last interim word was emitted before Chrome finished revising it.**
   `out of comp` was emitted before it became `out of compliance`. `c3cc0f3`
   held back the final word of the non-final part until another word followed
   or the result became final.

## Tests

The current test run on **2026-12-19** passed **56 test files and 381 tests**
(`npm test`, which first runs the TypeScript check and Vite build).

Coverage includes:

- ledger, clock, word budget, point status and number canonicalisation;
- fuzzy alignment, skip detection, content-word confirmation, coverage and
  final-sentence crediting;
- planner, bridge prompt/checks and timing/cooldown/card lifecycle, catch-up
  trigger, plain-plan drops and per-line caps, partial-success application,
  failed-line repair, timeout fallback, must-say guard and replay simulations;
- Chrome microphone state machine, restart/watchdog behavior, WebSocket
  streaming, WAV encoding and final transcript handling;
- Express routes, access-code enforcement, in-memory rate and daily limits,
  production route disabling, static serving and the Vite proxy route list;
- UI formatting, live states, end-state summaries, event wording, `Now`
  following the speaker, and a built-front-end scan for Fireworks key prefixes.
- reading-column rendering, fixed top band and rail layout, speaking-time pace,
  bridge-reading handling, restore-before-finish behavior, and the live-reading
  and early-finish reproduction scenarios.

The tests do not call Fireworks unless explicitly run against a live key; the
live model measurements are recorded separately in
[`results-live.md`](../results-live.md).
