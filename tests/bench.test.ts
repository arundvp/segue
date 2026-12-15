import { describe, expect, it } from 'vitest';
import { runScenario, toCsv, type Fixture } from '../scripts/bench';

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

describe('runScenario', () => {
  it('fires on OFF_SCRIPT for the tangent variant', async () => {
    const row = await runScenario(fixture, 'tangent', {});
    expect(row.scenario).toBe('tiny');
    expect(row.variant).toBe('tangent');
    expect(row.model).toBe('code');
    expect(row.tokens_per_second).toBe(0);
    expect(row.budget).toBe('pass');
    expect(row.must_say).toBe('pass');
  });

  it('fires on pace drift for the slow variant', async () => {
    const row = await runScenario(fixture, 'slow', {});
    expect(row.variant).toBe('slow');
    expect(row.kept).toBe(false);
  });

  it('throws when nothing ever triggers', async () => {
    await expect(runScenario(fixture, 'short', {})).rejects.toThrow(/no rewrite trigger/);
  });

  it('measures time with the injected clock', async () => {
    let t = 1000;
    const row = await runScenario(fixture, 'tangent', {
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
    const row = await runScenario(fixture, 'tangent', {});
    const csv = toCsv([row]);
    const lines = csv.trim().split('\n');
    expect(lines[0]).toBe(
      'scenario,variant,budget,must_say,already_said,duplicate,drop,' +
        'ms_to_rewrite,tokens_per_second,model,kept',
    );
    expect(lines[1]).toContain('tiny,tangent,pass,pass,pass,pass,pass');
    expect(lines[1]).toContain('code');
  });
});
