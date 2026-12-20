# How Segue works

Segue is a rehearsal teleprompter that follows the speaker. It keeps the script
in code, listens for the speaker's words, and asks a language model only to
write text. Every threshold below is read from the current source code.

## What code decides and what the model writes

| What happens | Who decides |
| --- | --- |
| Script order, Frozen lines, point statuses, clock, measured pace and script state | Plain code (`src/ledger.ts`, `src/session*.ts`, `src/planner.ts`) |
| Matching heard words, fuzzy matching, numbers, 70% credit and finish rules | Plain code (`src/aligner.ts`, `src/numbers.ts`, `src/coverage.ts`) |
| Reserving time for must-say points and dropping optional points | Plain code (`src/must-say-guard.ts`, `src/planner.ts`) |
| Triggering catch-up, plain-plan drops, per-line caps, timeout and fallback | Plain code (`src/session.ts`, `src/catchup*.ts`) |
| Checking every bridge and catch-up candidate before display | Plain code (`src/verifier.ts`, `src/catchup-verify.ts`) |
| Writing one bridge sentence | Model, as text only (`src/planner.ts` prompt) |
| Writing shortened catch-up lines within their caps | Model, as text only (`src/planner.ts` prompt) |
| Showing, rejecting, dropping or applying anything | Plain code, never the model |
| Drawing the reading column, fixed top band and Dropped rail card | Plain code (`index.html`, `src/ui-render.ts`, `src/view.ts`) |

The model never changes the ledger, the clock or a point status. It receives a
prompt and returns text; plain code parses that text, checks it and either
shows it or rejects it.

## The tracker

Heard words are normalised by ignoring case and punctuation. A heard word
matches a script word when their edit distance is at most **1 for words up to
5 letters** and at most **2 for longer words** (`src/aligner.ts`). A truncated
word also matches when the shorter word is at least **3 letters** long and the
longer word starts with it with a length difference of at most **8**.

Numbers are canonicalised before comparison (`src/numbers.ts`): digits and
words cover **0–100**, ordinals, percentages and decades, so `14` matches
`fourteen`, `1st` matches `first`, and `20%` matches `twenty percent`.

The aligner looks ahead up to `WINDOW = 40` script words. Position advances
only when `CONFIRMATIONS = 2` of the last `CONFIRMATION_WINDOW = 3` heard
words match consecutive script words in order, and at least one of those two
is a non-common word. Crossing into a later point needs both confirming words
to be non-common. Common words alone can never confirm progress across a
point boundary. Off-script detection counts non-common words only:
`UNMATCHED_LIMIT = 4` non-common words in a row that match nothing in the
window put the session into `OFF_SCRIPT`. Common words neither count nor
reset that run. When two confirming words land in a later point, the event is
`SKIPPED`; `followSpeaker` moves that later point to `Now` and drops the
skipped optional point so the screen follows the speaker. Moving from one
point to the next in order is not a skip; Activity logs a skip only when a
pending point was actually passed over and remains skipped for 3 seconds.
Off-script speech is also logged only after the off-script state has held for
3 seconds. While `OFF_SCRIPT`, matching is restricted to the displayed current
line: the current line does not change, a skip cannot happen during the drift,
and a whole-line skip that does not confirm before the off-script limit is
treated as a tangent.

Coverage counts a word only for the point the tracker's position is inside
when that word is heard; words heard earlier cannot pre-credit later points.
A point is **credited** when at least **70%** of its words have been heard
while inside it (`CREDIT_THRESHOLD = 0.7` in `src/coverage.ts`). Credited is
what drives the must-say chip and the finish summary. A point is **finished**
when any one of these holds: two of its last three words have been heard
(`LAST_WORDS_WINDOW = 3`, `LAST_WORDS_NEEDED = 2`), the speaker is confirmed
inside the next point by two consecutive non-common words, or the point is
credited and the speaker has been silent for **1.5 seconds**. `Now` changes
only when a point is finished. Words from Chrome's final sentences also count
only for the point the tracker is inside when that final sentence arrives.

Pace is measured over a rolling **20-second** window (`PACE_WINDOW_SEC = 20`)
after at least **10 words** (`MIN_WORDS_FOR_PACE = 10`) and **5 seconds**
(`MIN_SECONDS_FOR_PACE = 5`). It is words heard divided by speaking time:
gaps longer than **2 seconds** between consecutive heard words count as
**2 seconds** (`MAX_PACE_GAP_SEC = 2`), and silence after the last word does
not reduce the pace. Measured pace is clamped to **60–300 wpm**
(`MIN_PACE = 60`, `MAX_PACE = 300`) and is used for projections, the must-say
guard, catch-up and restoration; time left remains real clock time. After
**3 seconds** without words, the top-bar pill reads `Listening · paused`.

## Reading column and top band

The live screen renders the current line and every upcoming planned line as
one vertical list in script order. All lines use the same Atkinson Hyperlegible
font, size, weight and column width, so wrapping does not change when a line
becomes current. Lines are distinguished by colour only: current `#FFFFFF`,
next `#A8A49C`, later `#8E8A83`. The current line has a `4px` `#F2B544` bar
and a small `Now` label, and always sits at the same top position.

When the current line finishes or is skipped, the column moves up by the
height of the leaving line(s) over **350 ms ease-out** while the leaving line
fades. Colour changes use the same duration. Under
`prefers-reduced-motion: reduce`, changes switch without animation. A
shortened line keeps its `Shortened to fit · N words to M` tag directly above
it and cross-fades its text over **200 ms**. The current line's text never
changes.

Above the column is a fixed-height band. Normally it holds the last-heard text
clipped to two lines; when a bridge is active it holds the bridge card in the
same band. Its height does not change, so showing or hiding a bridge does not
move the reading line. Dropped lines leave the column and appear in the
Dropped card below Must say in the right rail. Must say and Dropped show their
full content; Activity is the card that shrinks and scrolls when space is
short.

## The must-say guard

The guard runs when pace is measured and catch-up is not busy
(`src/must-say-guard.ts`, called from `src/session-base.ts`). It computes the
remaining word capacity as measured pace times minutes left, then reserves
only words still to be said for each pending must-say point, multiplied by
**1.1** (a **10%** margin, literal `1.1` in `must-say-guard.ts`). The line
being read reserves its remaining words; a credited line reserves nothing.
Optional points stay only while they fit in the leftover capacity, taken in
script order. The first Frozen line and any point the speaker has started are
never dropped; an unstarted optional point in the second Frozen slot can be
dropped. A drop is logged against a must-say point that still needs time, or
`the clock` when none does; it never names a point that is already said.

Related timing constants are `OFF_SCRIPT_DELAY_MS = 3000` for re-planning,
`COOLDOWN_MS = 10000`, `BRIDGE_DELAY_MS = 1500`,
`BRIDGE_COOLDOWN_MS = 10000` and `BRIDGE_RETURN_WORDS = 3` in
`src/session.ts`, `MIN_WORDS_FOR_DRIFT = 20`, `MAX_PACE_GAP_SEC = 2` in
`src/pace.ts`,
`CATCH_UP_COOLDOWN_MS = 15000`, `CATCH_UP_MIN_GAP_MS = 5000`,
`CATCH_UP_OVER_BUDGET = 0.1` and `PACE_BUDGET_DROP = 0.15` in
`src/session-base.ts`, and `CATCH_UP_TIMEOUT_MS = 4000` in
`src/catchup-run.ts`. The Cut 60 seconds action never leaves fewer than
**30 seconds** remaining (`src/ledger.ts`); the UI disables the button when a
60-second cut would leave fewer than 30 seconds.

### Bridge timing

The bridge runs on its own clock, separate from re-planning and catch-up. It
is requested once **1.5 seconds** have passed since the session entered
`OFF_SCRIPT` and at least **6 tangent words** are available, whichever is
later. It never waits for a final result: the prompt uses finalized tangent
sentences when any exist, otherwise the stable interim words already passed
to the tracker. New and retry bridge requests have their own **10-second**
cooldown and are not blocked by a re-plan or an in-flight catch-up. One drift
produces at most one shown bridge; a new bridge needs a new drift that starts
after the speaker has returned to the script. The bridge card stays visible
until the speaker has matched **3 words** of the next line and does not
expire. Words that match the bridge sentence while its card is shown count as
reading the bridge: they do not move the tracker into the next line and are
not treated as off-script speech. After the bridge, the tracker expects the
next line from its first word. If the speaker comes back before the bridge
response arrives, the
late response is discarded and Activity logs
`Bridge not needed: you came back`. A shown bridge logs its model time and the
time since drift, for example `Bridge written · 0.9 s · shown 3.1 s after you
drifted`. At the end of the script there is no bridge request: when no point
is pending after the current one, or the current last point is already
credited, Activity logs
`Off script at the end: nothing left to bridge to` instead. Activity entries
are sorted by their talk-time timestamp, newest first.

### Microphone silence and banners

Chrome's `no-speech` error is normal silence: it shows no banner, restarts
recognition quietly, and the pill reads `Listening · waiting for you` until
speech resumes. The red banner is reserved for a blocked microphone or for no
audio at all detected during the first **30 seconds** after Start. When a
banner appears it sits above the live top bar in normal flow, so it never
covers the script.

### Dropped points and the shared projection

Every second, `Session.tick` re-evaluates dropped optional points that the
speaker has not passed (`src/projection.ts`). A dropped point is restored when
the pending words plus that point fit in the remaining capacity with a
**15%** margin (`RESTORE_MARGIN = 1.15`). The restore check also runs before a
talk can end because no lines remain pending: if a dropped line fits in the
time left at the speaking pace, it is restored and the talk continues; the
talk ends only when nothing is pending and nothing can be restored, or when
time is up. Restoration is logged as `Point N restored: there is time`. A
point restored within the last **10 seconds** (`RESTORE_COOLDOWN_MS = 10000`
in `src/session-base.ts`) is kept from being dropped again during that window.
The header projection in `clockSummary` calls the same `projectionFor`
calculation as the restore and schedule decisions, so the pace projection and
the dropped-line decision cannot disagree. Catch-up drops and points the
speaker has already passed are not restored.

## The verifier

### Bridge checks

`checkBridge` in `src/verifier.ts` returns `pass` or the first specific reason.
The prompt asks for at most **22 words**, and the verifier enforces these rules:

| Check | Current rule | Example rejected |
| --- | --- | --- |
| Empty | At least one word is required | `""` |
| Too long | More than **22** words | A 23-word sentence |
| Ends with a dash | Trimmed text must not end with `-`, an en dash or an em dash | `So the detour brings us back to the ask and—` |
| New number | A digit token must already appear in the script or spoken text | `We shipped it in 2024.` |
| New name | A capitalised word after the first must already appear in the script or spoken text | `That is exactly what Priya warned us about.` |
| Repeats the next point | If the next point has more than 2 words, the bridge must not end with all of them; if it has 2 or fewer, no word of 3+ letters from it may appear | `So the detour brings us to what we cut.` for next point `What we cut` |

### Catch-up checks

Before the model is called, plain code applies the plan: it drops optional
points from the end until the remaining candidate words are within **35%** of
the budget (`CATCH_UP_PLAN_OVER_BUDGET = 0.35`). The candidates are the points
after the two stage lines plus the Next line itself when it has not been
started and can be shortened. With a budget under **10**
(`MINIMUM_BUDGET = 10`) it drops every optional candidate point. The line under
Now is never rewritten or dropped, and Next is locked as soon as any of its
words has been matched. Each remaining point then gets its own cap:
`min(original words, max(floor(original words × budget / total words),
ceil(original words × 0.6), distinct number tokens))`. The prompt lists each
line as `p3 | max 18 words | text` and asks for one rewritten line per id
within its cap. `inspectCatchUp` in `src/catchup-verify.ts` checks candidates
in this order: structure, per-line cap, line length, numbers, names, negation,
coverage and sentence.

| Check | Current rule | Example rejected |
| --- | --- | --- |
| Structure | No unknown ids, no already-said points, no duplicates, no must-say point dropped, and every must-say point appears once | `drop| p3` when `p3` is must-say |
| Per-line cap | Each line is at or under its cap; the cap uses the budget share rounded down, with a **60%** floor and a floor for distinct number tokens (`one`, `first`, `second` ignored as words) | `p3` with a cap of 18 returned at 24 words: `budget: p3 has 24 words, cap is 18` |
| Line length | No line may be longer than its original point's word count | A 13-word rewrite of a 12-word point |
| Numbers | Every number in the original must remain, and no new number may be added; word-form `one`, `first` and `second` are ignored here, while digits such as `1`, `1st` and `2nd` still count | Changing `fourteen` to `forty`, dropping `nine`, or adding `2026` |
| Names | No capitalised word after the first that is absent from the original | Adding `Priya` to a point that did not name her |
| Negation | If the original has `not`, `no`, `never`, `n't` or `without`, the rewrite must keep a negation; `without` counts as preserving one | `We do not remove a security check` → `We remove a security check` loses `not` |
| Coverage | At least **50%** of the rewrite's non-common words must come from the original (`kept.length * 2 >= lineWords.length`) | Replacing the original content words with a different plan |
| Sentence | No semicolon; at least **8 words**; keeps at least **65%** of the original's non-common words | `Fourteen to five; nine days to two; security check not removed.` |

The three parallel candidates are evaluated line by line. Passing lines are
accepted (the longest passing line within its cap wins for each id); a line
that fails keeps its original text. If any lines failed, one repair call asks
for those failed lines only and quotes the failure, for example
`budget: p3 has 24 words, cap is 18`. If the accepted set still exceeds the
budget, optional lines are dropped from the end until it fits. If no line
passes, or the whole attempt exceeds **4 seconds**, the plain-code schedule is
used. Every threshold here is the current value in the source files named
above.
