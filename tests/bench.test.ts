import { describe, expect, it } from 'vitest';
import { runScenario, toCsv, type Fixture } from '../scripts/bench';
import type { PlanOutcome } from '../src/planner';

const fixture: Fixture = {
  id: 'tiny',
  title: 'tiny placeholder',
  targetSec: 20,
  points: [
    { id: 'p1', text: 'alpha beta gamma delta epsilon', must: true },
    { id: 'p2', text: 'zeta eta theta iota kappa', must: false },
    { id: 'p3', text: 'lambda mu nu xi omicron', must: true },
    { id: 'p4', text: 'pi rho sigma tau upsilon', must: false },
  ],
  voiceSample: ['a short voice sample.'],
  variants: {
    tangent: {
      transcript:
        'alpha beta gamma delta epsilon zz zz zz zz zz zz zeta eta theta iota kappa ' +
        'lambda mu nu xi omicron pi rho sigma tau upsilon',
    },
    slow: {
      transcript:
        'alpha beta gamma delta epsilon zeta eta theta iota kappa ' +
        'lambda mu nu xi omicron pi rho sigma tau upsilon',
      wpmFactor: 0.7,
    },
    short: { transcript: 'alpha beta gamma delta epsilon' },
  },
};

const outcome: PlanOutcome = {
  schedule: { order: ['p1', 'p3', 'p2', 'p4'], drops: [] },
  kept: true,
  repaired: false,
  attempts: 1,
  replies: [
    { text: '', model: 'fake-model', ttftMs: 1, totalMs: 2, outputTokens: 10 },
  ],
};

const planFn = async () => outcome;

describe('runScenario', () => {
  it('fires on OFF_SCRIPT for the tangent variant', async () => {
    const row = await runScenario(fixture, 'tangent', { planUrl: '/plan', planFn });
    expect(row.scenario).toBe('tiny');
    expect(row.variant).toBe('tangent');
    expect(row.kept).toBe(true);
    expect(row.model).toBe('fake-model');
    expect(row.budget).toBe('pass');
    expect(row.tokens_per_second).toBe(5000);
    expect(row.ms_to_rewrite).toBeGreaterThanOrEqual(0);
  });

  it('fires on pace drift for the slow variant', async () => {
    const row = await runScenario(fixture, 'slow', { planUrl: '/plan', planFn });
    expect(row.variant).toBe('slow');
    expect(row.kept).toBe(true);
  });

  it('throws when nothing ever triggers', async () => {
    await expect(
      runScenario(fixture, 'short', { planUrl: '/plan', planFn }),
    ).rejects.toThrow(/no rewrite trigger/);
  });

  it('measures time with the injected clock', async () => {
    let t = 1000;
    const row = await runScenario(fixture, 'tangent', {
      planUrl: '/plan',
      planFn,
      now: () => {
        t += 250;
        return t;
      },
    });
    expect(row.ms_to_rewrite).toBe(250);
  });
});

describe('toCsv', () => {
  it('writes a header and one row per scenario', async () => {
    const row = await runScenario(fixture, 'tangent', { planUrl: '/plan', planFn });
    const csv = toCsv([row]);
    const lines = csv.trim().split('\n');
    expect(lines[0]).toBe(
      'scenario,variant,budget,must_say,already_said,duplicate,drop,' +
        'ms_to_rewrite,tokens_per_second,model,kept',
    );
    expect(lines[1]).toContain('tiny,tangent,pass,pass,fail,pass,pass');
    expect(lines[1]).toContain('fake-model');
  });
});
