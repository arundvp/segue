import { describe, expect, it } from 'vitest';
import { Session } from '../src/session';
import type { CatchUpReply } from '../src/planner';

const words = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => prefix + index).join(' ');

const talk = (afterFrozenWords: number) => [
  { id: 'p1', text: 'frozenword', must: true },
  { id: 'p2', text: 'secondword', must: true },
  { id: 'p3', text: words('w', afterFrozenWords), must: true },
];

const fail = async (): Promise<CatchUpReply> => ({
  candidate: { lines: [], drops: [] },
  model: 'stub', ttftMs: 1, totalMs: 2, outputTokens: 0,
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const deps = (now: () => number) => ({ now, catchUpFn: fail, log: () => {}, paceMeasured: true });

describe('catch-up trigger', () => {
  it('fires when on script and after-frozen words exceed the budget by more than 10%', async () => {
    const session = new Session(talk(34), 12.8, deps(() => 0));
    session.tick(0);
    expect(session.catchUpCount).toBe(1);
    await flush();
  });

  it('does not fire at exactly 10% over the budget', async () => {
    const session = new Session(talk(33), 12.8, deps(() => 0));
    session.tick(0);
    expect(session.catchUpCount).toBe(0);
    await flush();
  });

  it('fires with no minimum after-frozen budget', async () => {
    const session = new Session(talk(5), 2, deps(() => 0));
    session.tick(0);
    expect(session.catchUpCount).toBe(1);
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
    const session = new Session(points, 60, deps(() => 0));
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
    expect(session.state.ledger.targetSec).toBe(30);
  });
  it('does not run catch-up until pace is measured (10 words and 5 seconds)', async () => {
    const session = new Session(talk(100), 30, { now: () => 0, catchUpFn: fail, log: () => {} });
    for (let index = 0; index < 9; index += 1) session.hear(['w0']);
    session.tick(5);
    expect(session.catchUpCount).toBe(0);
    session.hear(['w0']);
    expect(session.catchUpCount).toBe(1);
    await flush();
  });

  it('re-plans inside the cooldown when measured pace shrinks the budget by more than 15%', async () => {
    let t = 0;
    const points = [
      { id: 'p1', text: words('a', 40), must: true },
      { id: 'p2', text: words('b', 40), must: true },
      { id: 'p3', text: words('c', 400), must: true },
    ];
    const session = new Session(points, 160, {
      now: () => t, paceMeasured: true, catchUpFn: fail, log: () => {},
    });
    session.tick(0);
    expect(session.catchUpCount).toBe(1);
    await flush();
    t = 6000;
    session.tick(6);
    expect(session.catchUpCount).toBe(1);
    const firstLine = points[0].text.split(' ');
    session.hear([firstLine[0]]);
    for (let index = 1; index < 11; index += 1) {
      session.tick(0.6);
      session.hear([firstLine[index]]);
    }
    expect(session.catchUpCount).toBe(2);
    await flush();
  });
});
