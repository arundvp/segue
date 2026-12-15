import { describe, expect, it } from 'vitest';
import { Session } from '../src/session';
import type { PlannerInput, PlanOutcome } from '../src/planner';

const points = [
  { id: 'p1', text: 'alpha beta', must: true },
  { id: 'p2', text: 'gamma delta', must: false },
  { id: 'p3', text: 'epsilon omega', must: true },
  { id: 'p4', text: 'eta theta', must: true },
];

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const outcome = (order: string[], kept = false): PlanOutcome => ({
  schedule: { order, drops: [] },
  kept,
  repaired: false,
  attempts: 1,
  replies: [{ text: '', model: 'test-model', ttftMs: 1, totalMs: 2, outputTokens: 3 }],
});

const quick = { offScriptDelayMs: 0, cooldownMs: 0 };
const passThrough = (order: string[]) => async () => outcome(order);

describe('Session', () => {
  it('marks a point said when its last word is heard', () => {
    const session = new Session(points, 60);
    session.hear(['alpha', 'beta']);
    expect(session.state.ledger.points[0].status).toBe('said');
  });

  it('asks for a rewrite off script and freezes the first two planned points', async () => {
    const session = new Session(points, 60, {
      planFn: passThrough(['p2', 'p3', 'p4']),
      ...quick,
    });
    session.hear(['alpha', 'beta']);
    session.hear(['zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    await flush();
    const state = session.state;
    expect(state.frozen).toEqual(['gamma delta', 'epsilon omega']);
    expect(state.planned).toEqual([{ id: 'p4', text: 'eta theta' }]);
    expect(state.model).toBe('test-model');
    expect(state.rewriting).toBe(false);
    expect(state.ledger.state).toBe('ON_SCRIPT');
    expect(state.ledger.frozenLines).toEqual(['gamma delta', 'epsilon omega']);
  });

  it('cancels an in-flight rewrite when a newer trigger fires', async () => {
    const pending: Array<{ resolve: (value: PlanOutcome) => void; signal?: AbortSignal }> = [];
    const planFn = (input: PlannerInput) =>
      new Promise<PlanOutcome>((resolve) => pending.push({ resolve, signal: input.signal }));

    const session = new Session(points, 60, { planFn, ...quick });
    session.hear(['alpha', 'beta', 'zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    await flush();
    expect(pending).toHaveLength(1);

    session.hear(['gamma', 'zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    await flush();
    expect(pending).toHaveLength(2);
    expect(pending[0].signal?.aborted).toBe(true);

    pending[1].resolve(outcome(['p3']));
    await flush();
    expect(session.state.frozen).toEqual(['epsilon omega']);

    pending[0].resolve(outcome(['p2']));
    await flush();
    expect(session.state.frozen).toEqual(['epsilon omega']);
  });

  it('keeps the current plan when the planner says kept', async () => {
    const session = new Session(points, 60, {
      planFn: async () => outcome([], true),
      ...quick,
    });
    session.hear(['alpha', 'beta', 'zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    await flush();
    expect(session.state.planned).toEqual([]);
    expect(session.state.frozen).toEqual([]);
    expect(session.state.ledger.state).toBe('OFF_SCRIPT');
  });

  it('does not blank the screen for an empty schedule', async () => {
    const session = new Session(points, 60, {
      planFn: async () => outcome([], false),
      offScriptDelayMs: 0,
      cooldownMs: 0,
    });
    session.hear(['alpha', 'beta', 'zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    await flush();
    expect(session.state.keptReason).toBe('nothing scheduled');
  });

  it('explains why the current plan was kept', async () => {
    const session = new Session(points, 60, {
      planFn: async () => outcome([], true),
      ...quick,
    });
    session.hear(['alpha', 'beta', 'zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    await flush();
    expect(session.state.keptReason).toContain('kept');
  });

  it('waits for off script to last before asking', async () => {
    let calls = 0;
    let t = 0;
    const session = new Session(points, 60, {
      now: () => t,
      planFn: async () => {
        calls += 1;
        return outcome(['p1']);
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

  it('does not ask for a rewrite once the budget is gone', async () => {
    let calls = 0;
    const session = new Session(points, 0, {
      planFn: async () => {
        calls += 1;
        return outcome(['p1']);
      },
      offScriptDelayMs: 0,
      cooldownMs: 0,
    });
    session.hear(['alpha', 'beta', 'zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    await flush();
    expect(calls).toBe(0);
  });

  it('marks a point said at seventy percent of its words', () => {
    const talk = [
      { id: 'p1', text: 'one two three four five six seven eight nine ten', must: true },
    ];
    const session = new Session(talk, 600);
    session.hear(['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'qqq', 'qqq', 'qqq']);
    expect(session.state.ledger.points[0].status).toBe('said');
  });

  it('marks the point said when days is heard as daze', () => {
    const talk = [{ id: 'p1', text: 'nine days to two', must: true }];
    const session = new Session(talk, 600);
    session.hear(['nine', 'daze', 'to', 'two']);
    expect(session.state.ledger.points[0].status).toBe('said');
  });

  it('collects missed script words', () => {
    const session = new Session(points, 60, {
      planFn: async () => outcome([], true),
      offScriptDelayMs: 0,
      cooldownMs: 0,
    });
    session.hear(['alpha', 'epsilon', 'omega']);
    expect(session.state.missed).toContain('beta');
  });

  it('fires once for a whole off-script stretch, not per word', async () => {
    let calls = 0;
    const planFn = async () => {
      calls += 1;
      return outcome(['p3']);
    };
    const session = new Session(points, 60, { planFn, ...quick });
    session.hear(['alpha', 'beta']);
    session.hear(Array.from({ length: 20 }, () => 'zz'));
    await flush();
    expect(calls).toBe(1);
  });

  it('surfaces planner errors', async () => {
    const session = new Session(points, 60, {
      planFn: async () => {
        throw new Error('plan request failed (500): boom');
      },
      ...quick,
    });
    session.hear(['alpha', 'beta', 'zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    await flush();
    expect(session.state.error).toContain('boom');
  });

  it('labels must-say chips said, scheduled or at risk', async () => {
    const session = new Session(points, 60, {
      planFn: passThrough(['p3']),
      ...quick,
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

  it('records tangents in the spoken history', async () => {
    const session = new Session(points, 60, {
      planFn: async () => outcome([], true),
      ...quick,
    });
    session.hear(['alpha', 'beta', 'zz', 'zz', 'zz', 'zz', 'zz', 'zz', 'outro.']);
    await flush();
    expect(session.state.ledger.spoken.join(' ')).toContain('zz');
  });

  it('keeps the default pace until there is enough speech to measure', () => {
    const session = new Session(points, 60);
    session.tick(1);
    session.hear(['alpha']);
    expect(session.state.ledger.paceWpm).toBe(150);
    session.tick(5);
    session.hear(['beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota', 'kappa']);
    expect(session.state.ledger.paceWpm).toBe(100);
  });
});
