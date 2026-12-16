import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  runCatchUpScenario,
  stubCatchUpReply,
  summarizeCatchUp,
  type CatchUpBenchRow,
} from '../scripts/bench';

const fixture = (id: string) =>
  JSON.parse(
    readFileSync(fileURLToPath(new URL('../fixtures/' + id + '.json', import.meta.url)), 'utf8'),
  );

const allChecks = {
  structure: true, budget: true, 'line-length': true, numbers: true,
  names: true, negation: true, coverage: true, sentence: true,
};

describe('runCatchUpScenario', () => {
  it('runs the slow variant with a stubbed model and reports verified time', async () => {
    let t = 0;
    let calls = 0;
    const row = await runCatchUpScenario(fixture('talk-1'), {
      now: () => t,
      catchUpFn: async (input) => {
        if (calls === 0) t += 250;
        calls += 1;
        return stubCatchUpReply(input);
      },
    });
    expect(row.scenario).toBe('talk-1');
    expect(row.variant).toBe('slow');
    expect(row.applied).toBe(true);
    expect(row.reason).toBe('');
    expect(row.ms_to_verified).toBe(250);
    expect(row.candidates).toHaveLength(3);
    expect(row.candidates.every((candidate) => candidate.checks.structure)).toBe(true);
  });
});

describe('summarizeCatchUp', () => {
  const row = (ms: number, checks = allChecks): CatchUpBenchRow => ({
    scenario: 'x', variant: 'slow', applied: true, reason: '',
    ms_to_verified: ms, model: 'm', tokens_per_second: 0,
    candidates: [{ checks: { ...checks }, model: 'm', tokens_per_second: 0 }],
  });

  it('reports applied count, check pass rates, median and slowest time', () => {
    const summary = summarizeCatchUp([row(100), row(300), row(200)]);
    expect(summary.scenarios).toBe(3);
    expect(summary.applied).toBe(3);
    expect(summary.median_ms).toBe(200);
    expect(summary.slowest_ms).toBe(300);
    expect(summary.check_rates.structure).toBe(1);
  });

  it('computes pass rates per check across candidates', () => {
    const bad = { ...allChecks, numbers: false, coverage: false };
    const summary = summarizeCatchUp([row(100, allChecks), row(100, bad)]);
    expect(summary.check_rates.numbers).toBe(0.5);
    expect(summary.check_rates.coverage).toBe(0.5);
    expect(summary.check_rates.budget).toBe(1);
  });

  it('ignores fallback rows when computing rewrite time', () => {
    const fallback: CatchUpBenchRow = {
      ...row(0), applied: false, reason: 'kept original (numbers)', ms_to_verified: -1,
    };
    const summary = summarizeCatchUp([row(120), fallback]);
    expect(summary.applied).toBe(1);
    expect(summary.median_ms).toBe(120);
    expect(summary.slowest_ms).toBe(120);
  });
});