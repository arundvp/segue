import { describe, expect, it } from 'vitest';
import { Session } from '../src/session';
import type { PlannerInput, PlanOutcome } from '../src/planner';
import type { PlanLine } from '../src/verifier';

const points = [
  { id: 'p1', text: 'alpha beta', must: true },
  { id: 'p2', text: 'gamma delta', must: false },
  { id: 'p3', text: 'epsilon zeta', must: true },
  { id: 'p4', text: 'eta theta', must: true },
];

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const outcome = (lines: PlanLine[], kept = false): PlanOutcome => ({
  lines,
  kept,
  repaired: false,
  attempts: 3,
  replies: [{ text: '', model: 'test-model', ttftMs: 1, totalMs: 2, outputTokens: 3 }],
});

const passThrough = (lines: PlanLine[]) => async () => outcome(lines);

describe('Session', () => {
  it('marks a point said when its last word is heard', () => {
    const session = new Session(points, 60, ['voice']);
    session.hear(['alpha', 'beta']);
    expect(session.state.ledger.points[0].status).toBe('said');
  });

  it('asks for a rewrite off script and freezes the first two lines', async () => {
    const lines: PlanLine[] = [
      { kind: 'bridge', text: 'bridge line' },
      { kind: 'point', id: 'p2', text: 'point two' },
      { kind: 'point', id: 'p3', text: 'point three' },
    ];
    const session = new Session(points, 60, ['voice'], { planFn: passThrough(lines), offScriptDelayMs: 0, cooldownMs: 0 });
    session.hear(['alpha', 'beta']);
    session.hear(['zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    await flush();
    const state = session.state;
    expect(state.frozen).toEqual(['bridge line', 'point two']);
    expect(state.planned).toEqual([{ kind: 'point', id: 'p3', text: 'point three' }]);
    expect(state.model).toBe('test-model');
    expect(state.rewriting).toBe(false);
    expect(state.ledger.state).toBe('ON_SCRIPT');
    expect(state.ledger.frozenLines).toEqual(['bridge line', 'point two']);
  });

  it('cancels an in-flight rewrite when a newer trigger fires', async () => {
    const pending: Array<{ resolve: (value: PlanOutcome) => void; signal?: AbortSignal }> = [];
    const planFn = (input: PlannerInput) =>
      new Promise<PlanOutcome>((resolve) => pending.push({ resolve, signal: input.signal }));

    const session = new Session(points, 60, ['voice'], { planFn, offScriptDelayMs: 0, cooldownMs: 0 });
    session.hear(['alpha', 'beta', 'zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    await flush();
    expect(pending).toHaveLength(1);

    session.hear(['gamma', 'zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    await flush();
    expect(pending).toHaveLength(2);
    expect(pending[0].signal?.aborted).toBe(true);

    pending[1].resolve(outcome([{ kind: 'point', id: 'p3', text: 'second answer' }]));
    await flush();
    expect(session.state.frozen).toEqual(['second answer']);

    pending[0].resolve(outcome([{ kind: 'point', id: 'p3', text: 'first answer' }]));
    await flush();
    expect(session.state.frozen).toEqual(['second answer']);
  });

  it('keeps the current plan when the planner says kept', async () => {
    const session = new Session(points, 60, ['voice'], {
      planFn: async () => outcome([], true),
    });
    session.hear(['alpha', 'beta', 'zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    await flush();
    expect(session.state.planned).toEqual([]);
    expect(session.state.frozen).toEqual([]);
    expect(session.state.ledger.state).toBe('OFF_SCRIPT');
  });

  it('fires once for a whole off-script stretch, not per word', async () => {
    let calls = 0;
    const planFn = async () => {
      calls += 1;
      return outcome([{ kind: 'point', id: 'p3', text: 'one plan' }]);
    };
    const session = new Session(points, 60, ['voice'], { planFn, offScriptDelayMs: 0, cooldownMs: 0 });
    session.hear(['alpha', 'beta']);
    session.hear(Array.from({ length: 20 }, () => 'zz'));
    await flush();
    expect(calls).toBe(1);
  });

  it('keeps the default pace until there is enough speech to measure', () => {
    const session = new Session(points, 60, ['voice']);
    session.tick(1);
    session.hear(['alpha']);
    expect(session.state.ledger.paceWpm).toBe(150);
    session.tick(5);
    session.hear(['beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota', 'kappa']);
    expect(session.state.ledger.paceWpm).toBe(100);
  });

  it('waits for off script to last before asking', async () => {
    let calls = 0;
    let t = 0;
    const session = new Session(points, 60, ['voice'], {
      now: () => t,
      planFn: async () => {
        calls += 1;
        return outcome([]);
      },
    });
    session.hear(['alpha', 'beta', 'zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    await flush();
    expect(calls).toBe(0);
    t = 3000;
    session.hear(['zz']);
    await flush();
    expect(calls).toBe(1);
  });

  it('records tangents in the spoken history', async () => {
    const session = new Session(points, 60, ['voice'], {
      planFn: async () => outcome([], true),
      offScriptDelayMs: 0,
      cooldownMs: 0,
    });
    session.hear(['alpha', 'beta', 'zz', 'zz', 'zz', 'zz', 'zz', 'zz', 'outro.']);
    await flush();
    expect(session.state.ledger.spoken.join(' ')).toContain('zz');
  });

  it('does not ask for a rewrite once the budget is gone', async () => {
    let calls = 0;
    const session = new Session(points, 0, ['voice'], {
      planFn: async () => {
        calls += 1;
        return outcome([]);
      },
      offScriptDelayMs: 0,
      cooldownMs: 0,
    });
    session.hear(['alpha', 'beta', 'zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    await flush();
    expect(calls).toBe(0);
  });

  it('explains why the current plan was kept', async () => {
    const session = new Session(points, 60, ['voice'], {
      planFn: async () => outcome([], true),
      offScriptDelayMs: 0,
      cooldownMs: 0,
    });
    session.hear(['alpha', 'beta', 'zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    await flush();
    expect(session.state.keptReason).toContain('kept');
  });

  it('collects missed script words', () => {
    const session = new Session(points, 60, ['voice'], {
      planFn: async () => outcome([], true),
      offScriptDelayMs: 0,
      cooldownMs: 0,
    });
    session.hear(['alpha', 'zeta']);
    expect(session.state.missed).toContain('beta');
  });

  it('surfaces planner errors', async () => {
    const session = new Session(points, 60, ['voice'], {
      planFn: async () => {
        throw new Error('plan request failed (500): boom');
      },
      offScriptDelayMs: 0, cooldownMs: 0,
    });
    session.hear(['alpha', 'beta', 'zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    await flush();
    expect(session.state.error).toContain('boom');
  });

  it('labels must-say chips said, scheduled or at risk', async () => {
    const session = new Session(points, 60, ['voice'], {
      planFn: passThrough([{ kind: 'point', id: 'p3', text: 'point three' }]),
      offScriptDelayMs: 0, cooldownMs: 0,
    });
    session.hear(['alpha', 'beta']);
    session.hear(['zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    await flush();
    const chips = session.state.chips;
    expect(chips.map((chip) => [chip.id, chip.state])).toEqual([
      ['p1', 'said'],
      ['p3', 'scheduled'],
      ['p4', 'at risk'],
    ]);
  });
});
