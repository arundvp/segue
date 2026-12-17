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
    ledger --> screen["Prompter screen<br/>Now / Next / Coming up / Activity"]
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
for must-say points and keeping the two Frozen lines stable. The verifier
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
  Session->>CatchUp: request catch-up (budget, mode)
  CatchUp->>API: 3 candidate requests in parallel
  API->>FW: chat completions (model auto)
  FW-->>API: text, served model, timings
  API-->>CatchUp: 3 replies
  CatchUp->>Verify: structure, budget, line length,<br/>numbers, names, negation, coverage, sentence
  Verify-->>CatchUp: pass or first failure
  alt a candidate passes
    CatchUp-->>Session: closest passing candidate to budget
  else all three fail
    CatchUp->>API: one repair call with failure messages
    API->>FW: chat completions (model auto)
    FW-->>API: corrected reply
    API-->>CatchUp: reply
    CatchUp->>Verify: verify repair
    alt repair passes
      Verify-->>CatchUp: pass
      CatchUp-->>Session: repaired candidate
    else repair fails or 4 s timeout
      Verify-->>CatchUp: failure
      CatchUp-->>Session: plain-code schedule fallback
    end
  end
  Session->>Session: apply lines and drops, rebuild aligner and coverage
  Session-->>UI: Shortened to fit, dropped lines, Activity
```

Catch-up starts only when the speaker is `ON_SCRIPT`, pace has been measured,
and words after the Frozen lines exceed the after-Frozen budget by more than
10%, subject to the minimum-gap and cooldown rules. In normal mode the app asks
the model for three candidates in parallel; in minimum mode it drops optional
points in code and asks for each must-say point shortened to at most 60% of its
words. Every candidate is checked by plain code for structure, budget, line
length, numbers, names, negation, coverage and sentence quality before
anything is shown. If all three fail, Segue makes one repair call that quotes
the failures, otherwise it selects the passing candidate whose total word
count is closest to the budget. A 4-second timeout covers the whole attempt;
if no verified rewrite is ready, the app falls back to the plain-code schedule.
Applied lines replace the planned text, drops stay dropped, and the aligner
and coverage counter are rebuilt from the text now on screen. The screen marks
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
  Session->>Session: tracker detects off script or drift
  Note over Session: off script >= 3 s or rewrite trigger;<br/>cooldown 10 s; skip if next point < 5 words
  Session->>Bridge: request bridge (finalized or recent spoken sentences, next point)
  Bridge->>API: one /plan call
  API->>FW: chat completions (model auto)
  FW-->>API: sentence, served model, timings
  API-->>Bridge: reply text
  Bridge->>Verify: empty? > 22 words? dash? new number or name? repeats next point?
  Verify-->>Bridge: pass or specific reason
  alt passes
    Bridge-->>Session: show bridge text
    Session-->>UI: Bridge back card; Activity "Bridge written"
  else rejected
    Verify-->>Bridge: reason
    Bridge-->>Session: no bridge text
    Session-->>UI: Activity "Bridge skipped: reason", no red banner
  end
```

When the tracker sees the speaker off script long enough, or the rewrite
trigger fires, the session schedules the next point and asks for a bridge only
if that point has at least five words. The bridge prompt uses finalized
sentences when available, otherwise the recent spoken sentences, plus the next
point, and asks for one sentence of at most 22 words that returns to the topic
without new facts. The server forwards one `/plan`
call to Fireworks with model `auto` and returns the text, served model and
timings. `checkBridge` runs in code and returns `pass` or a specific reason:
empty, too long, ends with a dash, new number, new name or repeats the next
point. Only a passing sentence appears in the Bridge back card, shown in its
own amber zone above the Frozen lines. A rejected sentence never becomes a red
banner; it is logged in Activity as `Bridge skipped: reason` while the
original script stays in place. The model only writes the sentence; the
tracker, verifier and screen decide whether it is shown.
