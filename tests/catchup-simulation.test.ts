import { describe, expect, it } from 'vitest';
import { Session } from '../src/session';

const letter = (value: number) => String.fromCharCode(97 + value);
const word = (point: number, index: number) =>
  'word' + letter(point) + letter(index % 26) + letter(Math.floor(index / 26));

const demo = Array.from({ length: 5 }, (_, point) => ({
  id: 'p' + (point + 1),
  text: Array.from({ length: 30 }, (_, index) => word(point, index)).join(' '),
  must: point === 0 || point === 3,
}));

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function simulate(targetSec: number, wpm: number): Promise<number> {
  const session = new Session(demo, targetSec, {
    log: () => {},
    bridgeFn: async () => ({ text: 'So back to the point.', model: 'stub', ttftMs: 0, totalMs: 0, ok: true }),
    catchUpFn: async () => ({
      candidate: { lines: [], drops: [] },
      model: 'stub', ttftMs: 0, totalMs: 0, outputTokens: 0,
    }),
  });
  const words = demo.map((point) => point.text).join(' ').split(/\s+/);
  for (const heard of words) {
    session.hear([heard]);
    session.tick(60 / wpm);
    if (session.catchUpCount > 0) {
      await flush();
      break;
    }
  }
  return session.catchUpCount;
}

describe('catch-up simulation with a ticking clock', () => {
  it('fires at 110 wpm for a 60 second target', async () => {
    expect(await simulate(60, 110)).toBeGreaterThanOrEqual(1);
  });

  it('fires at 130 wpm for a 60 second target', async () => {
    expect(await simulate(60, 130)).toBeGreaterThanOrEqual(1);
  });

  it('does not fire at 150 wpm for a 90 second target', async () => {
    expect(await simulate(90, 150)).toBe(0);
  });
});