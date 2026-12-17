import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createLedger, type PointInput } from '../src/ledger.ts';
import { Session } from '../src/session.ts';
import { buildBridgePrompt, buildCatchUpPrompt, parseCatchUpReply, tokensPerSecond, type BridgeOutcome, type CatchUpReply } from '../src/planner.ts';
import { checkBridge } from '../src/verifier.ts';
import { plan } from '../server/index.ts';

interface Fixture {
  id: string;
  targetSec: number;
  points: PointInput[];
  variants: Record<string, { transcript: string; wpmFactor?: number }>;
}

interface CallRow {
  kind: 'bridge' | 'catch-up';
  scenario: string;
  model: string;
  ttftMs: number;
  totalMs: number;
  outputTokens: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const median = (values: number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
};

function table(rows: CallRow[]): string {
  const models = [...new Set(rows.map((row) => row.model))].sort();
  const lines = [
    '| Model | Calls | Median TTFT | Slowest TTFT | Median total | Slowest total | Median tokens/s |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];
  for (const model of models) {
    const group = rows.filter((row) => row.model === model);
    const ttfts = group.map((row) => row.ttftMs);
    const totals = group.map((row) => row.totalMs);
    const tps = group.map((row) => tokensPerSecond(row.outputTokens, row.totalMs));
    lines.push(
      `| ${model} | ${group.length} | ${median(ttfts)} ms | ${Math.max(...ttfts)} ms | ` +
      `${median(totals)} ms | ${Math.max(...totals)} ms | ${median(tps)} |`,
    );
  }
  return lines.join('\n');
}

async function main(): Promise<void> {
  const apiKey = process.env.FIREWORKS_API_KEY;
  if (!apiKey) throw new Error('FIREWORKS_API_KEY is not set');
  const dir = fileURLToPath(new URL('../fixtures/', import.meta.url));
  const fixtures = readdirSync(dir).filter((name) => name.endsWith('.json')).sort()
    .map((name) => JSON.parse(readFileSync(join(dir, name), 'utf8')) as Fixture);
  const calls: CallRow[] = [];
  const bridgeResults: Array<{ scenario: string; pass: boolean }> = [];

  for (const fixture of fixtures) {
    const nextText = fixture.points[4]?.text ?? fixture.points[fixture.points.length - 1].text;
    const spoken = [fixture.points[0].text];
    const result = await plan({
      prompt: buildBridgePrompt(spoken, nextText),
      apiKey,
      fetchImpl: fetch,
      now: () => performance.now(),
    });
    calls.push({
      kind: 'bridge', scenario: fixture.id, model: result.model,
      ttftMs: result.ttftMs, totalMs: result.totalMs, outputTokens: result.outputTokens,
    });
    const verdict = checkBridge(result.text, createLedger(fixture.points, fixture.targetSec), spoken, nextText);
    bridgeResults.push({ scenario: fixture.id, pass: verdict === 'pass' });
  }

  const catchUpScenarios: Array<{ scenario: string; triggered: boolean; applied: boolean; reason: string }> = [];
  for (const fixture of fixtures) {
    const pending: Promise<unknown>[] = [];
    const catchUpFn = async (input: { points: Parameters<typeof buildCatchUpPrompt>[0]; budget: number; failures?: string[] }): Promise<CatchUpReply> => {
      const work = plan({
        prompt: buildCatchUpPrompt(input.points, input.budget, input.failures),
        apiKey,
        fetchImpl: fetch,
        now: () => performance.now(),
      }).then((result) => {
        calls.push({
          kind: 'catch-up', scenario: fixture.id, model: result.model,
          ttftMs: result.ttftMs, totalMs: result.totalMs, outputTokens: result.outputTokens,
        });
        return {
          candidate: parseCatchUpReply(result.text),
          model: result.model,
          ttftMs: result.ttftMs,
          totalMs: result.totalMs,
          outputTokens: result.outputTokens,
        };
      });
      pending.push(work.catch(() => undefined));
      return work;
    };
    const bridgeFn = async (): Promise<BridgeOutcome> => ({
      text: 'So the detour brings us back to the next point.',
      model: 'stub', ttftMs: 0, totalMs: 0, ok: true,
    });
    const session = new Session(fixture.points, fixture.targetSec, {
      offScriptDelayMs: 0, cooldownMs: 0, log: () => {}, bridgeFn, catchUpFn,
    });
    const variant = fixture.variants.slow;
    const wpm = 150 * (variant.wpmFactor ?? 1);
    let triggered = 0;
    for (const word of variant.transcript.split(/\s+/).filter(Boolean)) {
      session.hear([word]);
      session.tick(60 / wpm);
      if (session.catchUpCount > triggered) {
        triggered = session.catchUpCount;
        break;
      }
    }
    if (triggered > 0) {
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline && session.state.rewriting) await sleep(50);
      await Promise.race([Promise.allSettled(pending), sleep(6000)]);
    }
    catchUpScenarios.push({
      scenario: fixture.id,
      triggered: triggered > 0,
      applied: session.state.caughtUpMs !== null,
      reason: session.state.keptReason,
    });
  }

  const bridgeCalls = calls.filter((row) => row.kind === 'bridge');
  const catchUpCalls = calls.filter((row) => row.kind === 'catch-up');
  const markdown = [
    '# Live Fireworks results (measured)',
    '',
    'Measured on 2026-12-16 by running `node --env-file-if-exists=.env --experimental-strip-types scripts/live-results.ts` against the Fireworks chat endpoint with model `auto`. Every number below comes from that run.',
    '',
    '## Per-model totals',
    '',
    table(calls),
    '',
    '## Bridge calls',
    '',
    table(bridgeCalls),
    '',
    `Bridge responses passing \`checkBridge\`: ${bridgeResults.filter((row) => row.pass).length}/${bridgeResults.length}.`,
    '',
    '## Catch-up calls',
    '',
    table(catchUpCalls),
    '',
    `Catch-up scenarios triggered: ${catchUpScenarios.filter((row) => row.triggered).length}/${catchUpScenarios.length}; applied: ${catchUpScenarios.filter((row) => row.applied).length}/${catchUpScenarios.length}.`,
    '',
    '| Scenario | Triggered | Applied | Kept reason |',
    '| --- | --- | --- | --- |',
    ...catchUpScenarios.map((row) => `| ${row.scenario} | ${row.triggered ? 'yes' : 'no'} | ${row.applied ? 'yes' : 'no'} | ${row.reason || '—'} |`),
    '',
    'All timings are wall-clock measurements from the server\'s `plan()` helper: TTFT is time to first streamed content token, total is time to the end of the stream, and tokens/s is output tokens divided by total time. Calls that did not return before the script stopped waiting are not in the table.',
    '',
  ].join('\n');
  writeFileSync(fileURLToPath(new URL('../results-live.md', import.meta.url)), markdown);
  console.log(markdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
