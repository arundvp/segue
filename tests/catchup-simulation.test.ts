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
const prefixes = ['zephyr', 'quartz', 'mimosa', 'jigsaw', 'vortex'];
const lengths = [30, 30, 20, 50, 20];
const suffix = (index: number) =>
  String.fromCharCode(97 + Math.floor(index / 26)) + String.fromCharCode(97 + (index % 26));
const demoPoints = prefixes.map((prefix, point) => ({
  id: 'p' + (point + 1),
  text: Array.from({ length: lengths[point] }, (_, index) => prefix + suffix(index)).join(' '),
  must: point === 0 || point === 3,
}));

function candidateFor(points: Array<{ id: string; text: string; must: boolean; words: number }>, budget: number) {
  const limit = budget < 10 ? 12 : Math.min(22, Math.floor(budget));
  const lines = points
    .filter((point) => point.must)
    .map((point) => ({
      id: point.id,
      text: point.text.split(' ').slice(0, Math.min(limit, point.words)).join(' '),
    }));
  return { lines, drops: [] };
}

const point4Said = (session: Session): boolean => session.state.ledger.points[3].status === 'said';

async function readFirstFrozen(wpm: number) {
  let t = 0;
  const session = new Session(demoPoints, 60, {
    now: () => t,
    log: () => {},
    bridgeFn: async () => ({ text: 'So back to the point.', model: 'stub', ttftMs: 0, totalMs: 0, ok: true }),
    catchUpFn: async (input) => ({
      candidate: candidateFor(input.points, input.budget),
      model: 'stub', ttftMs: 0, totalMs: 0, outputTokens: 0,
    }),
  });
  let rounds = 0;
  while (session.state.ledger.targetSec - session.state.ledger.elapsedSec > 0 && rounds < 20) {
    if (point4Said(session)) break;
    rounds += 1;
    const line = session.state.frozen[0];
    if (!line) break;
    for (const word of line.split(/\s+/).filter(Boolean)) {
      session.hear([word]);
      session.tick(60 / wpm);
      t += (60 / wpm) * 1000;
      await flush();
      if (session.state.ledger.targetSec - session.state.ledger.elapsedSec <= 0) break;
      if (point4Said(session)) break;
    }
  }
  return session;
}

describe('must-say protection simulation', () => {
  for (const wpm of [100, 80]) {
    it('marks must-say point 4 said before time is up at ' + wpm + ' wpm', async () => {
      const session = await readFirstFrozen(wpm);
      expect(session.state.ledger.points[3].status).toBe('said');
      expect(session.state.ledger.targetSec - session.state.ledger.elapsedSec).toBeGreaterThan(0);
    });
  }
});