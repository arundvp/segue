import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/index.ts';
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
import { plan, shouldRewrite, type PlannerInput, type PlanOutcome } from '../src/planner.ts';
import {
  checkBridge,
  checkDrop,
  checkMustSay,
  checkSaidIds,
  checkSentenceShape,
  checkWordBudget,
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
  word_budget: Flag;
  must_say: Flag;
  already_said: Flag;
  bridge: Flag;
  sentence: Flag;
  drop: Flag;
  ms_to_rewrite: number;
  tokens_per_second: number;
  model: string;
  kept: boolean;
}

export interface ScenarioDeps {
  planUrl: string;
  planFn?: (input: PlannerInput) => Promise<PlanOutcome>;
  now?: () => number;
}

const COLUMNS: Array<keyof Row> = [
  'scenario', 'variant', 'word_budget', 'must_say', 'already_said', 'bridge',
  'sentence', 'drop', 'ms_to_rewrite', 'tokens_per_second', 'model', 'kept',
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
  const runPlan = deps.planFn ?? ((input: PlannerInput) => plan(input));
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
    const planned = await runPlan({
      ledger,
      voiceSample: fixture.voiceSample,
      currentPlan: [],
      planUrl: deps.planUrl,
    });
    const elapsedMs = now() - began;
    const tokens = planned.replies.reduce((sum, reply) => sum + reply.outputTokens, 0);
    const seconds = planned.replies.reduce((sum, reply) => sum + reply.totalMs, 0) / 1000;
    const lines = planned.lines;

    return {
      scenario: fixture.id,
      variant: variantName,
      word_budget: flag(checkWordBudget(lines, ledger)),
      must_say: flag(checkMustSay(lines, ledger)),
      already_said: flag(checkSaidIds(lines, ledger)),
      bridge: flag(checkBridge(lines, ledger)),
      sentence: flag(checkSentenceShape(lines)),
      drop: flag(checkDrop(lines, ledger)),
      ms_to_rewrite: Math.round(elapsedMs),
      tokens_per_second: seconds > 0 ? Math.round((tokens / seconds) * 10) / 10 : 0,
      model: planned.replies.at(-1)?.model ?? '',
      kept: planned.kept,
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

  const server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const { port } = server.address() as AddressInfo;
  const rows: Row[] = [];

  try {
    for (const fixture of fixtures) {
      for (const variant of ['tangent', 'skip', 'slow', 'reorder']) {
        const row = await runScenario(fixture, variant, {
          planUrl: 'http://127.0.0.1:' + port + '/plan',
        });
        rows.push(row);
        console.log(
          row.scenario + '/' + row.variant + ': ' + row.ms_to_rewrite + ' ms, ' +
            row.model + (row.kept ? ' (kept current plan)' : ''),
        );
      }
    }
  } finally {
    server.close();
  }

  writeFileSync(fileURLToPath(new URL('../results.csv', import.meta.url)), toCsv(rows));
  console.log('wrote ' + rows.length + ' rows to results.csv');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
