# Live Fireworks results (measured)

Measured on 2026-12-16 by running `node --env-file-if-exists=.env --experimental-strip-types scripts/live-results.ts` against the Fireworks chat endpoint with model `auto`. Every number below comes from that run.

## Per-model totals

| Model | Calls | Median TTFT | Slowest TTFT | Median total | Slowest total | Median reasoning tokens | Median content tokens | Median tokens/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| deepseek-v4p1-flash-1214-ultrafast | 25 | 853 ms | 1432 ms | 1150 ms | 1745 ms | 0 | 307 | 245.3 |

## Bridge calls

| Model | Calls | Median TTFT | Slowest TTFT | Median total | Slowest total | Median reasoning tokens | Median content tokens | Median tokens/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| deepseek-v4p1-flash-1214-ultrafast | 5 | 784 ms | 1041 ms | 796 ms | 1045 ms | 0 | 22 | 24.9 |

Bridge responses passing `checkBridge`: 5/5.

## Catch-up calls

| Model | Calls | Median TTFT | Slowest TTFT | Median total | Slowest total | Median reasoning tokens | Median content tokens | Median tokens/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| deepseek-v4p1-flash-1214-ultrafast | 20 | 867 ms | 1432 ms | 1176 ms | 1745 ms | 0 | 320 | 256 |

Catch-up scenarios triggered: 5/5; applied: 5/5.

Median time to applied catch-up: 2511 ms; slowest: 3171 ms (n=5).

Catch-up candidate lines passing per-line checks: 58/385 (15.1%).

Lines shortened in applied scenarios: 35; scenarios that timed out at 4 s and used the plain plan: 0/5.

Reasoning effort used: none.

| Scenario | Triggered | Applied | Shortened | Dropped | Time to apply | Kept reason / note |
| --- | --- | --- | ---: | ---: | ---: | --- |
| talk-1 | yes | yes | 6 | 5 | 2657 ms | — |
| talk-2 | yes | yes | 3 | 6 | 3171 ms | — |
| talk-3 | yes | yes | 6 | 5 | 2066 ms | — |
| talk-4 | yes | yes | 10 | 4 | 2511 ms | — |
| talk-5 | yes | yes | 10 | 4 | 2299 ms | — |

All timings are wall-clock measurements from the server's `plan()` helper: TTFT is time to first streamed content token, total is time to the end of the stream, and tokens/s is output tokens divided by total time. The 4-second catch-up limit falls back to the plain plan while a late call is discarded; calls that did not return before the script stopped waiting are not in the table.
