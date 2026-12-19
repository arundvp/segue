import { describe, expect, it } from 'vitest';
import { Session } from '../src/session';
import { countWords, createLedger, setPace } from '../src/ledger';
import { runMustSayGuard } from '../src/must-say-guard';

const words = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => prefix + index).join(' ');

const points = [
  { id: 'p1', text: words('a', 10), must: false },
  { id: 'p2', text: words('b', 5), must: false },
  { id: 'p3', text: words('c', 5), must: true },
  { id: 'p4', text: words('d', 5), must: true },
];

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('must-say guard', () => {
  it('drops an unstarted optional point in the second Frozen slot and logs it', async () => {
    const session = new Session(points, 10, {
      now: () => 0,
      paceMeasured: true,
      log: () => {},
      catchUpFn: async () => ({
        candidate: { lines: [], drops: [] },
        model: 'stub', ttftMs: 0, totalMs: 0, outputTokens: 0,
      }),
    });
    session.tick(0);
    await flush();
    const state = session.state;
    expect(state.ledger.points[0].status).toBe('pending');
    expect(state.ledger.points[1].status).toBe('dropped');
    expect(state.ledger.points[1].dropReason).toBe('must-say');
    expect(state.ledger.points[2].status).toBe('pending');
    expect(state.ledger.points[3].status).toBe('pending');
    expect(state.frozen[0]).toBe(points[0].text);
    expect(state.events.some((event) => event.includes('dropped p2 to protect p3'))).toBe(true);
  });

  it('never drops the first Frozen line and protects a second Frozen point once started', async () => {
    const session = new Session(points, 10, {
      now: () => 0,
      paceMeasured: true,
      log: () => {},
    });
    session.hear(['b0']);
    const state = session.state;
    expect(state.ledger.points[0].status).toBe('pending');
    expect(state.ledger.points[1].status).toBe('pending');
    expect(state.frozen).toEqual([points[0].text, points[1].text]);
    expect(state.events.some((event) => event.includes('dropped p2'))).toBe(false);
  });

  it('reserves only remaining must-say words and never protects with a credited point', () => {
    const ledger = setPace(createLedger([
      { id: 'p1', text: words('must', 29), must: true },
      { id: 'p2', text: words('next', 10), must: true },
      { id: 'p3', text: words('option', 28), must: false },
    ], 30), 120);
    const credited = {
      ...ledger,
      points: ledger.points.map((point) => point.id === 'p1' ? { ...point, credited: true } : point),
    };
    const result = runMustSayGuard({
      ledger: credited,
      order: ['p1', 'p2', 'p3'],
      frozen: [credited.points[0].text, credited.points[1].text],
      started: () => false,
      remainingWords: (id) => id === 'p1' ? 0 : countWords(credited.points.find((point) => point.id === id)?.text ?? ''),
    });
    expect(result.drops).toEqual([]);
    expect(result.ledger.points[2].status).toBe('pending');
  });

  it('does not name a credited must-say point as the drop target', () => {
    const ledger = setPace(createLedger([
      { id: 'p1', text: words('must', 29), must: true },
      { id: 'p2', text: words('option', 28), must: false },
    ], 10), 120);
    const credited = {
      ...ledger,
      points: ledger.points.map((point, index) => index === 0 ? { ...point, credited: true } : point),
    };
    const result = runMustSayGuard({
      ledger: credited,
      order: ['p1', 'p2'],
      frozen: [credited.points[0].text],
      started: () => false,
      remainingWords: (id) => id === 'p1' ? 0 : countWords(credited.points.find((point) => point.id === id)?.text ?? ''),
    });
    expect(result.drops).toHaveLength(1);
    expect(result.drops[0]).toEqual({ id: 'p2', protect: 'the clock' });
  });
});
