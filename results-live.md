# Live Fireworks results (measured)

Measured on 2026-12-19 by running `node --env-file-if-exists=.env --experimental-strip-types scripts/live-results.ts` against the Fireworks chat endpoint with model `auto`. Every number below comes from that run.

## Per-model totals

| Model | Calls | Median TTFT | Slowest TTFT | Median total | Slowest total | Median reasoning tokens | Median content tokens | Median tokens/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| deepseek-v4p1-flash-1214-ultrafast | 20 | 848 ms | 1338 ms | 962 ms | 1490 ms | 0 | 287 | 270 |
| glm-5p3 | 1 | 0 ms | 0 ms | 5514 ms | 5514 ms | 1180 | 0 | 214 |
| glm-5p3-flash | 1 | 1479 ms | 1479 ms | 3104 ms | 3104 ms | 0 | 217 | 69.9 |

## Bridge calls

| Model | Calls | Median TTFT | Slowest TTFT | Median total | Slowest total | Median reasoning tokens | Median content tokens | Median tokens/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| deepseek-v4p1-flash-1214-ultrafast | 5 | 825 ms | 907 ms | 826 ms | 908 ms | 0 | 22 | 28.1 |

Bridge responses passing `checkBridge`: 5/5.

## Catch-up calls

| Model | Calls | Median TTFT | Slowest TTFT | Median total | Slowest total | Median reasoning tokens | Median content tokens | Median tokens/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| deepseek-v4p1-flash-1214-ultrafast | 15 | 871 ms | 1338 ms | 1033 ms | 1490 ms | 0 | 291 | 298.8 |
| glm-5p3 | 1 | 0 ms | 0 ms | 5514 ms | 5514 ms | 1180 | 0 | 214 |
| glm-5p3-flash | 1 | 1479 ms | 1479 ms | 3104 ms | 3104 ms | 0 | 217 | 69.9 |

Catch-up scenarios triggered: 5/5; applied: 2/5.

Median time to applied catch-up: 2049 ms; slowest: 2079 ms (n=2).

Catch-up candidate lines passing per-line checks: 58/295 (19.7%).

Lines shortened in applied scenarios: 15; scenarios that timed out at 4 s and used the plain plan: 3/5.

Reasoning effort used: none.

| Scenario | Triggered | Applied | Shortened | Dropped | Time to apply | Kept reason / note |
| --- | --- | --- | ---: | ---: | ---: | --- |
| talk-1 | yes | yes | 13 | 5 | 2079 ms | — |
| talk-2 | yes | no | 0 | 3 | — | timed out, used plain plan |
| talk-3 | yes | no | 0 | 3 | — | timed out, used plain plan |
| talk-4 | yes | yes | 2 | 8 | 2019 ms | — |
| talk-5 | yes | no | 0 | 3 | — | timed out, used plain plan |

All timings are wall-clock measurements from the server's `plan()` helper: TTFT is time to first streamed content token, total is time to the end of the stream, and tokens/s is output tokens divided by total time. The 4-second catch-up limit falls back to the plain plan while a late call is discarded; calls that did not return before the script stopped waiting are not in the table.
