import { describe, expect, it } from 'vitest';
import { Session } from '../src/session';

const words = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => prefix + index).join(' ');

const talk = (afterFrozenWords: number) => [
  { id: 'p1', text: 'f0', must: false },
  { id: 'p2', text: 'g0', must: false },
  { id: 'p3', text: words('w', afterFrozenWords), must: true },
];

describe('catch-up trigger', () => {
  it('fires when on script and after-frozen words exceed the budget by more than 10%', () => {
    const session = new Session(talk(34), 12, { now: () => 0 });
    session.tick(0);
    expect(session.catchUpCount).toBe(1);
  });

  it('does not fire at exactly 10% over the budget', () => {
    const session = new Session(talk(33), 12, { now: () => 0 });
    session.tick(0);
    expect(session.catchUpCount).toBe(0);
  });

  it('requires a budget of at least 30 words', () => {
    const low = new Session(talk(40), 11.6, { now: () => 0 });
    low.tick(0);
    expect(low.catchUpCount).toBe(0);
    const enough = new Session(talk(40), 12, { now: () => 0 });
    enough.tick(0);
    expect(enough.catchUpCount).toBe(1);
  });

  it('requires the speaker to be on script', () => {
    const session = new Session(talk(100), 30, { now: () => 0, offScriptDelayMs: 0, cooldownMs: 0 });
    session.hear(['zz1', 'zz2', 'zz3', 'zz4', 'zz5', 'zz6']);
    expect(session.state.ledger.state).toBe('OFF_SCRIPT');
    session.tick(0);
    expect(session.catchUpCount).toBe(0);
  });

  it('waits 15 seconds between catch-ups', () => {
    let t = 0;
    const session = new Session(talk(100), 30, { now: () => t });
    session.tick(0);
    expect(session.catchUpCount).toBe(1);
    t = 14999;
    session.tick(0);
    expect(session.catchUpCount).toBe(1);
    t = 15000;
    session.tick(0);
    expect(session.catchUpCount).toBe(2);
  });

  it('excludes the two Frozen lines from the after-frozen word count', () => {
    const points = [
      { id: 'p1', text: words('f', 50), must: false },
      { id: 'p2', text: words('g', 50), must: false },
      { id: 'p3', text: words('w', 10), must: true },
    ];
    const session = new Session(points, 30, { now: () => 0 });
    session.tick(0);
    expect(session.catchUpCount).toBe(0);
  });

  it('Cut 60 seconds lowers the target and fires the same trigger', () => {
    const session = new Session(talk(200), 120, { now: () => 0 });
    session.tick(0);
    expect(session.catchUpCount).toBe(0);
    session.cutTarget(60);
    expect(session.state.ledger.targetSec).toBe(60);
    expect(session.catchUpCount).toBe(1);
    session.cutTarget(60);
    expect(session.state.ledger.targetSec).toBe(0);
  });
});