import { describe, expect, it } from 'vitest';
import { Session } from '../src/session';
import type { CatchUpPoint } from '../src/verifier';

const prefixes = ['zephyr', 'quartz', 'mimosa', 'jigsaw', 'vortex'];
const lengths = [30, 30, 20, 50, 20];
const suffix = (index: number) =>
  String.fromCharCode(97 + Math.floor(index / 26)) + String.fromCharCode(97 + (index % 26));

const demo = prefixes.map((prefix, point) => ({
  id: 'p' + (point + 1),
  text: Array.from({ length: lengths[point] }, (_, index) => prefix + suffix(index)).join(' '),
  must: point === 0 || point === 3,
}));

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function candidateFor(points: CatchUpPoint[], budget: number) {
  const limit = budget < 10 ? 12 : Math.min(22, Math.floor(budget));
  const lines = points
    .filter((point) => point.must)
    .map((point) => ({
      id: point.id,
      text: point.text.split(' ').slice(0, Math.min(limit, point.words)).join(' '),
    }));
  return { lines, drops: [] };
}

describe('catch-up replay: point 1 at 80 wpm then point 4', () => {
  it('never calls catch-up with zero points and keeps points 2, 3 and 5 out of Frozen', async () => {
    const calls: CatchUpPoint[][] = [];
    let t = 0;
    const session = new Session(demo, 60, {
      now: () => t,
      log: () => {},
      bridgeFn: async () => ({ text: 'So back to the point.', model: 'stub', ttftMs: 0, totalMs: 0, ok: true }),
      catchUpFn: async (input) => {
        calls.push(input.points);
        return {
          candidate: candidateFor(input.points, input.budget),
          model: 'stub', ttftMs: 0, totalMs: 0, outputTokens: 0,
        };
      },
    });
    const read = async (text: string) => {
      for (const word of text.split(' ')) {
        session.hear([word]);
        session.tick(60 / 80);
        t += (60 / 80) * 1000;
        await flush();
      }
    };
    await read(demo[0].text);
    await read(demo[3].text);
    expect(session.catchUpCount).toBeGreaterThanOrEqual(1);
    expect(session.catchUpCount).toBeLessThanOrEqual(3);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((points) => points.length > 0)).toBe(true);
    const state = session.state;
    for (const text of state.frozen) {
      expect([demo[1].text, demo[2].text, demo[4].text]).not.toContain(text);
    }
    expect(state.frozen).toEqual([]);
    expect(state.planned).toEqual([]);
    expect(state.ledger.points.every((point) => point.status !== 'pending')).toBe(true);
    expect(state.ledger.points[1].status).toBe('dropped');
    expect(state.ledger.points[2].status).toBe('dropped');
    expect(state.ledger.points[4].status).toBe('dropped');
  });
});
describe('catch-up with no eligible points', () => {
  it('makes no model call and logs nothing', async () => {
    const points = [
      { id: 'p1', text: 'frozen one line here now.', must: false },
      { id: 'p2', text: 'frozen two line here now.', must: false },
      { id: 'p3', text: Array(10).fill('alpha').join(' '), must: false },
    ];
    const calls: CatchUpPoint[][] = [];
    const logs: string[] = [];
    const session = new Session(points, 7.2, {
      now: () => 0,
      paceMeasured: true,
      log: (line) => logs.push(line),
      catchUpFn: async (input) => {
        calls.push(input.points);
        return {
          candidate: { lines: [], drops: [] },
          model: 'stub', ttftMs: 0, totalMs: 0, outputTokens: 0,
        };
      },
    });
    session.tick(0);
    await flush();
    expect(calls).toEqual([]);
    expect(logs).toEqual([]);
    expect(session.catchUpCount).toBe(0);
    expect(session.state.events).toEqual([]);
    expect(session.state.ledger.points[2].status).toBe('dropped');
    expect(session.state.planned).toEqual([]);
  });
});
