# Architecture

Segue has one browser application and one Node server. The browser decides what
the speaker sees; the server only serves the page and forwards model prompts.
The three diagrams below describe the runtime as the code is now.

## Runtime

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

The browser captures speech through Chrome's recognizer, which emits interim
and final text to Segue's speech source. The tracker aligns heard words against
the script with fuzzy matching and a 40-word look-ahead window, while the
coverage counter credits only words heard while the tracker is inside that
point. Both update the ledger,
which is the single source of truth for point status, clock, measured pace and
script state. Plain code runs the must-say guard and scheduler, reserving time
for must-say points, keeping Now fixed and allowing an unstarted Next line to
be shortened while locking it once the speaker starts it. The verifier
checks every model-written bridge or catch-up candidate before the prompter
screen is allowed to show it. In production the same Node server serves
`dist/`, answers `/healthz`, and exposes the API. API routes pass through the
access-code gate and in-memory limits before `/plan` forwards a prompt to
Fireworks with model `auto`. The server streams the reply back with the served
model and timings, and the browser verifies it before updating the stage.

## One catch-up

```mermaid
sequenceDiagram
  participant Session
  participant CatchUp as Catch-up code
  participant Verify as Verifier
  participant API as Segue /plan
  participant FW as Fireworks auto
  participant UI as Prompter screen
  Session->>Session: measure pace, check trigger
  Note over Session: ON_SCRIPT, pace measured,<br/>after-Frozen words > budget x 1.1,<br/>minimum-gap and cooldown rules
  Session->>CatchUp: request catch-up (budget, plain-plan drops, per-line caps)
  CatchUp->>Session: apply plain-plan drops before any model call
  CatchUp->>API: 3 candidate requests in parallel (one line per id, within cap)
  API->>FW: chat completions (model auto)
  FW-->>API: text, served model, timings
  API-->>CatchUp: 3 replies
  CatchUp->>Verify: per-line checks (cap, line length,<br/>numbers, names, negation, coverage, sentence)
  Verify-->>CatchUp: passing lines and failures
  alt at least one line passed
    CatchUp-->>Session: passing shortened lines; failed lines keep original text
  end
  alt any lines failed
    CatchUp->>API: one repair call for failed lines only, quoting cap and count
    API->>FW: chat completions (model auto)
    FW-->>API: corrected reply
    API-->>CatchUp: reply
    CatchUp->>Verify: verify repair lines
    Verify-->>CatchUp: additional passing lines
  end
  alt no line passed or 4 s timeout
    CatchUp-->>Session: plain-code schedule fallback
  end
  Session->>Session: apply lines, drop optional lines from the end if still over budget,<br/>rebuild aligner and coverage
  Session-->>UI: Shortened to fit, dropped lines, Activity
```

Catch-up starts only when the speaker is `ON_SCRIPT` and pace has been
measured. It fires when candidate words exceed the budget by more than 10%,
or after the must-say guard drops lines while the projection is still behind
and a must-say line is unshortened, subject to the minimum-gap and cooldown
rules. The unstarted Next line is a candidate when it can be shortened; Now is
never rewritten or dropped, and Next becomes locked once any of its words is
matched. Plain code first drops optional points from the end until the
remaining lines are within 35% of the budget, then gives every remaining line
its own cap based on its share of the remaining words, with a 60% floor and a
floor for its numbers. The model is
asked for three candidates in parallel, one rewritten line per id within its
cap. Every returned line is checked by plain code for cap, line length,
numbers, names, negation, coverage and sentence quality. Passing lines are
accepted; failed lines keep their original text. If any failed, Segue makes
one repair call for those failed lines only, quoting the cap and count. If the
accepted set still exceeds the budget, optional lines are dropped from the end
until it fits. A 4-second timeout covers the whole attempt; if no line passes
or the timeout expires, the app falls back to the plain-code schedule. Applied
lines replace the planned text, drops stay dropped, and the aligner and
coverage counter are rebuilt from the text now on screen. The screen marks
shortened lines with `Shortened to fit`, explains dropped lines, and records
the result in Activity; the model writes text, never the decision.

## One bridge

```mermaid
sequenceDiagram
  participant Speech as Speech source
  participant Session
  participant Bridge as Bridge code
  participant Verify as checkBridge
  participant API as Segue /plan
  participant FW as Fireworks auto
  participant UI as Prompter screen
  Speech->>Session: words
  Session->>Session: tracker detects 4 non-common misses in a row
  Note over Session: off script >= 1.5 s and >= 6 tangent words;<br/>bridge cooldown 10 s; skip if next point < 5 words
  Session->>Bridge: request bridge (finalized tangent sentences or interim words, next point)
  Bridge->>API: one /plan call
  API->>FW: chat completions (model auto)
  FW-->>API: sentence, served model, timings
  API-->>Bridge: reply text
  Bridge->>Verify: empty? > 22 words? dash? new number or name? repeats next point?
  Verify-->>Bridge: pass or specific reason
  alt passes
    alt speaker still off script
      Bridge-->>Session: show bridge text
      Session-->>UI: Bridge back card until 3 words of next line
    else speaker came back before reply
      Bridge-->>Session: discard late reply
      Session-->>UI: Activity "Bridge not needed: you came back"
    end
  else rejected
    Verify-->>Bridge: reason
    Bridge-->>Session: no bridge text
    Session-->>UI: Activity "Bridge skipped: reason", no red banner
  end
```

The tracker goes off script after four non-common words in a row match nothing
in the window; common words neither count nor reset that run. Once the session
has been off script for 1.5 seconds and at least six tangent words are
available, the bridge is requested; it never waits for a final result. It has
its own 10-second cooldown and is not blocked by a re-plan or catch-up. The
bridge prompt uses finalized tangent sentences when any exist, otherwise the
stable interim words passed to the tracker, plus the next point, and asks for
one sentence of at most 22 words that returns to the topic without new facts.
The server forwards one `/plan`
call to Fireworks with model `auto` and returns the text, served model and
timings. `checkBridge` runs in code and returns `pass` or a specific reason:
empty, too long, ends with a dash, new number, new name or repeats the next
point. Only a passing sentence appears in the Bridge back card, shown in the
fixed-height top band above the reading column, until the speaker says three
words of the next line; it does not expire. One drift produces at most one
shown bridge; a new bridge needs a new drift after the speaker returns to the
script. Words matching the bridge sentence count as reading the bridge and do
not move the tracker into the next line. A shown bridge Activity entry includes its
model time and how long after drift it appeared. If the speaker returns before the reply
arrives, the reply is discarded and Activity logs `Bridge not needed: you came
back`. A rejected sentence never becomes a red banner; it is logged in
Activity as `Bridge skipped: reason` while the original script stays in place.
At the end of the script, when no pending point follows the current one (or
the last point is already credited), no bridge request is made and Activity
logs `Off script at the end: nothing left to bridge to`.
The model only writes the sentence; the tracker, verifier and screen decide
whether it is shown.
