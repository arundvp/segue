# Live Fireworks results (measured)

Measured on 2026-12-16 by running `node --env-file-if-exists=.env --experimental-strip-types scripts/live-results.ts` against the Fireworks chat endpoint with model `auto`. Every number below comes from that run.

## Per-model totals

| Model | Calls | Median TTFT | Slowest TTFT | Median total | Slowest total | Median reasoning tokens | Median content tokens | Median tokens/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| deepseek-v4p1-flash-1214-ultrafast | 23 | 819 ms | 2189 ms | 1030 ms | 2421 ms | 0 | 348 | 271.2 |
| glm-5p3 | 1 | 5847 ms | 5847 ms | 7632 ms | 7632 ms | 647 | 293 | 123.2 |

## Bridge calls

| Model | Calls | Median TTFT | Slowest TTFT | Median total | Slowest total | Median reasoning tokens | Median content tokens | Median tokens/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| deepseek-v4p1-flash-1214-ultrafast | 5 | 703 ms | 1002 ms | 737 ms | 1006 ms | 0 | 25 | 34.7 |

Bridge responses passing `checkBridge`: 5/5.

## Catch-up calls

| Model | Calls | Median TTFT | Slowest TTFT | Median total | Slowest total | Median reasoning tokens | Median content tokens | Median tokens/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| deepseek-v4p1-flash-1214-ultrafast | 18 | 847 ms | 2189 ms | 1051 ms | 2421 ms | 0 | 352 | 300 |
| glm-5p3 | 1 | 5847 ms | 5847 ms | 7632 ms | 7632 ms | 647 | 293 | 123.2 |

Catch-up scenarios triggered: 5/5; applied: 1/5.

Median time to verified catch-up: 1054 ms; slowest: 1054 ms (n=1).

Catch-up candidate checks passing `verifyCatchUp`: 1/19.

Reasoning effort used: none.

| Scenario | Triggered | Applied | Kept reason |
| --- | --- | --- | --- |
| talk-1 | yes | no | kept original (budget: 258 words over 213) |
| talk-2 | yes | yes | — |
| talk-3 | yes | no | kept original (budget: 257 words over 196) |
| talk-4 | yes | no | kept original (budget: 256 words over 195) |
| talk-5 | yes | no | — |

All timings are wall-clock measurements from the server's `plan()` helper: TTFT is time to first streamed content token, total is time to the end of the stream, and tokens/s is output tokens divided by total time. Calls that did not return before the script stopped waiting are not in the table.
