# Live Fireworks results (measured)

Measured on 2026-12-16 by running `node --env-file-if-exists=.env --experimental-strip-types scripts/live-results.ts` against the Fireworks chat endpoint with model `auto`. Every number below comes from that run.

## Per-model totals

| Model | Calls | Median TTFT | Slowest TTFT | Median total | Slowest total | Median tokens/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| deepseek-v4p1-flash-1214-ultrafast | 14 | 15166 ms | 24593 ms | 15398 ms | 24879 ms | 770 |
| glm-5p3-flash | 1 | 1306 ms | 1306 ms | 1550 ms | 1550 ms | 45.2 |

## Bridge calls

| Model | Calls | Median TTFT | Slowest TTFT | Median total | Slowest total | Median tokens/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| deepseek-v4p1-flash-1214-ultrafast | 4 | 1383 ms | 1739 ms | 1397 ms | 1760 ms | 329 |
| glm-5p3-flash | 1 | 1306 ms | 1306 ms | 1550 ms | 1550 ms | 45.2 |

Bridge responses passing `checkBridge`: 4/5.

## Catch-up calls

| Model | Calls | Median TTFT | Slowest TTFT | Median total | Slowest total | Median tokens/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| deepseek-v4p1-flash-1214-ultrafast | 10 | 15462 ms | 24593 ms | 15691 ms | 24879 ms | 813 |

Catch-up scenarios triggered: 5/5; applied: 0/5.

| Scenario | Triggered | Applied | Kept reason |
| --- | --- | --- | --- |
| talk-1 | yes | no | — |
| talk-2 | yes | no | — |
| talk-3 | yes | no | — |
| talk-4 | yes | no | — |
| talk-5 | yes | no | — |

All timings are wall-clock measurements from the server's `plan()` helper: TTFT is time to first streamed content token, total is time to the end of the stream, and tokens/s is output tokens divided by total time. Calls that did not return before the script stopped waiting are not in the table.
