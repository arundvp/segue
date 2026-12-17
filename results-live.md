# Live Fireworks results (measured)

Measured on 2026-12-16 by running `node --env-file-if-exists=.env --experimental-strip-types scripts/live-results.ts` against the Fireworks chat endpoint with model `auto`. Every number below comes from that run.

## Per-model totals

| Model | Calls | Median TTFT | Slowest TTFT | Median total | Slowest total | Median reasoning tokens | Median content tokens | Median tokens/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| deepseek-v4p1-flash-1214-ultrafast | 25 | 807 ms | 1109 ms | 1048 ms | 1402 ms | 0 | 318 | 270.8 |

## Bridge calls

| Model | Calls | Median TTFT | Slowest TTFT | Median total | Slowest total | Median reasoning tokens | Median content tokens | Median tokens/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| deepseek-v4p1-flash-1214-ultrafast | 5 | 805 ms | 989 ms | 819 ms | 1012 ms | 0 | 24 | 27.2 |

Bridge responses passing `checkBridge`: 5/5.

## Catch-up calls

| Model | Calls | Median TTFT | Slowest TTFT | Median total | Slowest total | Median reasoning tokens | Median content tokens | Median tokens/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| deepseek-v4p1-flash-1214-ultrafast | 20 | 814 ms | 1109 ms | 1090 ms | 1402 ms | 0 | 323 | 278 |

Catch-up scenarios triggered: 5/5; applied: 5/5.

Median time to applied catch-up: 2246 ms; slowest: 2338 ms (n=5).

Catch-up candidate lines passing per-line checks: 55/390 (14.1%).

Lines shortened in applied scenarios: 36; scenarios that timed out at 4 s and used the plain plan: 0/5.

Reasoning effort used: none.

| Scenario | Triggered | Applied | Shortened | Dropped | Time to apply | Kept reason / note |
| --- | --- | --- | ---: | ---: | ---: | --- |
| talk-1 | yes | yes | 6 | 5 | 2246 ms | — |
| talk-2 | yes | yes | 10 | 4 | 1961 ms | — |
| talk-3 | yes | yes | 7 | 5 | 2338 ms | — |
| talk-4 | yes | yes | 5 | 5 | 2023 ms | — |
| talk-5 | yes | yes | 8 | 4 | 2259 ms | — |

All timings are wall-clock measurements from the server's `plan()` helper: TTFT is time to first streamed content token, total is time to the end of the stream, and tokens/s is output tokens divided by total time. The 4-second catch-up limit falls back to the plain plan while a late call is discarded; calls that did not return before the script stopped waiting are not in the table.
