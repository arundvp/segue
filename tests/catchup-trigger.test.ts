import { describe, expect, it } from 'vitest';
import { Session } from '../src/session';
import type { CatchUpReply } from '../src/planner';

const words = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => prefix + index).join(' ');

const talk = (afterFrozenWords: number) => [
  { id: 'p1', text: 'f0', must: false },
  { id: 'p2', text: 'g0', must: false },
  { id: 'p3', text: words('w', afterFrozenWords), must: true },
];

const fail = async (): Promise<CatchUpReply> => ({
  candidate: { lines: [], drops: [] },
  model: 'stub', ttftMs: 1, totalMs: 2, outputTokens: 0,
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const deps = (now: () => number) => ({ now, catchUpFn: fail, log: () => {} });

describe('catch-up trigger', () => {
  it('fires when on script and after-frozen words exceed the budget by more than 10%', async () => {
    const session = new Session(talk(34), 12, deps(() => 0));
    session.tick(0);
    expect(session.catchUpCount).toBe(1);
    await flush();
  });

  it('does not fire at exactly 10% over the budget', async () => {
    const session = new Session(talk(33), 12, deps(() => 0));
    session.tick(0);
    expect(session.catchUpCount).toBe(0);
    await flush();
  });

  it('requires a budget of at least 30 words', async () => {
    const low = new Session(talk(40), 11.6, deps(() => 0));
    low.tick(0);
    expect(low.catchUpCount).toBe(0);
    const enough = new Session(talk(40), 12, deps(() => 0));
    enough.tick(0);
    expect(enough.catchUpCount).toBe(1);
    await flush();
  });

  it('requires the speaker to be on script', async () => {
    const session = new Session(talk(100), 30, {
      ...deps(() => 0), offScriptDelayMs: 0, cooldownMs: 0,
      bridgeFn: async () => ({ text: 'So back to the point.', model: 'm', ttftMs: 1, totalMs: 2, ok: true }),
    });
    session.hear(['zz1', 'zz2', 'zz3', 'zz4', 'zz5', 'zz6']);
    expect(session.state.ledger.state).toBe('OFF_SCRIPT');
    session.tick(0);
    expect(session.catchUpCount).toBe(0);
    await flush();
  });

  it('waits 15 seconds between catch-ups', async () => {
    let t = 0;
    const points = [1, 2, 3, 4, 5, 6].map((n) => ({ id: 'p' + n, text: words('m' + n + '_', 30), must: true }));
    const session = new Session(points, 36, deps(() => t));
    session.tick(0);
    expect(session.catchUpCount).toBe(1);
    await flush();
    t = 14999;
    session.tick(0);
    expect(session.catchUpCount).toBe(1);
    t = 15000;
    session.tick(0);
    expect(session.catchUpCount).toBe(2);
    await flush();
  });

  it('excludes the two Frozen lines from the after-frozen word count', async () => {
    const points = [
      { id: 'p1', text: words('f', 50), must: false },
      { id: 'p2', text: words('g', 50), must: false },
      { id: 'p3', text: words('w', 10), must: true },
    ];
    const session = new Session(points, 30, deps(() => 0));
    session.tick(0);
    expect(session.catchUpCount).toBe(0);
  });

  it('Cut 60 seconds lowers the target and fires the same trigger', async () => {
    const session = new Session(talk(200), 120, deps(() => 0));
    session.tick(0);
    expect(session.catchUpCount).toBe(0);
    session.cutTarget(60);
    expect(session.state.ledger.targetSec).toBe(60);
    expect(session.catchUpCount).toBe(1);
    await flush();
    session.cutTarget(60);
    expect(session.state.ledger.targetSec).toBe(0);
  });
});