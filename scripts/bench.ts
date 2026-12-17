import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  advanceClock,
  createLedger,
  markSaid,
  setPace,
  setState,
  type Ledger,
  type PointInput,
} from '../src/ledger.ts';
import { alignWord, buildScript, initialAlignState } from '../src/aligner.ts';
import { buildCatchUpPrompt, parseCatchUpReply, schedule, shouldRewrite, type CatchUpReply } from '../src/planner.ts';
import type { CatchUpPoint } from '../src/verifier.ts';
import { plan, ModelApiError } from '../server/index.ts';
import { CATCH_UP_CHECKS, runCatchUpScenario, summarizeCatchUp, type CatchUpBenchRow } from './catchup-bench.ts';

export { CATCH_UP_CHECKS, runCatchUpScenario, summarizeCatchUp, stubCatchUpReply, checkCatchUpCandidate } from './catchup-bench.ts';
export type { CatchUpBenchRow, CatchUpSummary, CatchUpCandidateRow } from './catchup-bench.ts';
import {
  checkBudget,
  checkDrop,
  checkDuplicates,
  checkMustSay,
  checkSaidIds,
  type CheckResult,
} from '../src/verifier.ts';

export interface Fixture {
  id: string;
  title: string;
  targetSec: number;
  points: PointInput[];
  voiceSample: string[];
  variants: Record<string, { transcript: string; wpmFactor?: number }>;
}

type Flag = 'pass' | 'fail';

export interface Row {
  scenario: string;
  variant: string;
  budget: Flag;
  must_say: Flag;
  already_said: Flag;
  duplicate: Flag;
  drop: Flag;
  ms_to_rewrite: number;
  tokens_per_second: number;
  model: string;
  kept: boolean;
}

export interface ScenarioDeps {
  now?: () => number;
}

const COLUMNS: Array<keyof Row> = [
  'scenario', 'variant', 'budget', 'must_say', 'already_said', 'duplicate',
  'drop', 'ms_to_rewrite', 'tokens_per_second', 'model', 'kept',
];

const flag = (result: CheckResult): Flag => (result === 'pass' ? 'pass' : 'fail');

export async function runScenario(
  fixture: Fixture,
  variantName: string,
  deps: ScenarioDeps,
): Promise<Row> {
  const variant = fixture.variants[variantName];
  if (!variant) {
    throw new Error('unknown variant ' + variantName);
  }
  const wpm = 150 * (variant.wpmFactor ?? 1);
  const start = createLedger(fixture.points, fixture.targetSec);
  const script = buildScript(start.points);
  const lastIndex = new Map<string, number>();
  script.forEach((word, index) => lastIndex.set(word.pointId, index));

  const now = deps.now ?? (() => performance.now());
  let ledger: Ledger = start;
  let align = initialAlignState();
  let spoken = 0;

  for (const word of variant.transcript.split(/\s+/).filter(Boolean)) {
    const heard = alignWord(align, word, script);
    align = heard.state;
    spoken += 1;
    ledger = setPace(advanceClock(ledger, 60 / wpm), wpm);
    const matched = heard.position > 0 ? script[heard.position - 1] : undefined;
    if (matched && lastIndex.get(matched.pointId) === heard.position - 1) {
      ledger = markSaid(ledger, matched.pointId);
    }
    const stateTrigger = heard.event === 'OFF_SCRIPT' || heard.event === 'SKIPPED';
    if (stateTrigger) {
      ledger = setState(ledger, heard.event);
    }
    const driftTrigger = spoken >= 20 && shouldRewrite(start, ledger);
    if (!stateTrigger && !driftTrigger) {
      continue;
    }

    const began = now();
    const planned = schedule(ledger);
    const elapsedMs = now() - began;

    return {
      scenario: fixture.id,
      variant: variantName,
      budget: flag(checkBudget(planned, ledger)),
      must_say: flag(checkMustSay(planned, ledger)),
      already_said: flag(checkSaidIds(planned, ledger)),
      duplicate: flag(checkDuplicates(planned, ledger)),
      drop: flag(checkDrop(planned, ledger)),
      ms_to_rewrite: Math.round(elapsedMs),
      tokens_per_second: 0,
      model: 'code',
      kept: false,
    };
  }

  throw new Error('no rewrite trigger for ' + fixture.id + '/' + variantName);
}

export function toCsv(rows: Row[]): string {
  const cell = (value: string | number | boolean): string => {
    const text = String(value);
    return /[",\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  };
  const lines = rows.map((row) => COLUMNS.map((key) => cell(row[key])).join(','));
  return [COLUMNS.join(','), ...lines].join('\n') + '\n';
}

async function main(): Promise<void> {
  const dir = fileURLToPath(new URL('../fixtures/', import.meta.url));
  const files = readdirSync(dir).filter((name) => name.endsWith('.json')).sort();
  const fixtures = files.map(
    (name) => JSON.parse(readFileSync(join(dir, name), 'utf8')) as Fixture,
  );

  const rows: Row[] = [];
  for (const fixture of fixtures) {
    for (const variant of ['tangent', 'skip', 'slow', 'reorder']) {
      const row = await runScenario(fixture, variant, {});
      rows.push(row);
      console.log(row.scenario + '/' + row.variant + ': ' + row.ms_to_rewrite + ' ms');
    }
  }

  writeFileSync(fileURLToPath(new URL('../results.csv', import.meta.url)), toCsv(rows));
  console.log('wrote ' + rows.length + ' rows to results.csv');

  const apiKey = process.env.FIREWORKS_API_KEY;
  const modelFn = apiKey
    ? async (input: { points: CatchUpPoint[]; budget: number; failures?: string[] }): Promise<CatchUpReply> => {
        const prompt = buildCatchUpPrompt(input.points, input.budget, input.failures);
        const maxTokens = 60 * input.points.length + 100;
        let result: Awaited<ReturnType<typeof plan>>;
        try {
          result = await plan({
            prompt, apiKey, fetchImpl: fetch, now: () => performance.now(),
            reasoningEffort: 'none', maxTokens,
          });
        } catch (error) {
          if (!(error instanceof ModelApiError) || error.status !== 400) throw error;
          result = await plan({
            prompt, apiKey, fetchImpl: fetch, now: () => performance.now(),
            reasoningEffort: 'low', maxTokens,
          });
        }
        return {
          candidate: parseCatchUpReply(result.text), model: result.model,
          ttftMs: result.ttftMs, totalMs: result.totalMs, outputTokens: result.outputTokens,
          reasoningTokens: result.reasoningTokens, contentTokens: result.contentTokens,
        };
      }
    : undefined;
  const catchUpRows: CatchUpBenchRow[] = [];
  for (const fixture of fixtures) {
    const row = await runCatchUpScenario(fixture, { catchUpFn: modelFn });
    catchUpRows.push(row);
    console.log(row.scenario + '/slow catch-up: ' + (row.applied ? 'applied in ' + row.ms_to_verified + ' ms' : row.reason));
  }
  const summary = summarizeCatchUp(catchUpRows);
  console.log('catch-up applied: ' + summary.applied + '/' + summary.scenarios);
  console.log('check pass rates: ' + CATCH_UP_CHECKS.map((check) => check + ' ' + Math.round(summary.check_rates[check] * 100) + '%').join(', '));
  console.log('trigger to verified rewrite: median ' + summary.median_ms + ' ms, slowest ' + summary.slowest_ms + ' ms');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
