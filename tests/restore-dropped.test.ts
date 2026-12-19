import { describe, expect, it } from 'vitest';
import { createLedger, type Ledger, type PointInput } from '../src/ledger';
import { Session } from '../src/session';
import { clockSummary } from '../src/ui-format';
import type { Schedule } from '../src/verifier';

const words = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => prefix + index).join(' ');

const fivePoints: PointInput[] = [
  { id: 'p1', text: 'alpha beta', must: true },
  { id: 'p2', text: 'gamma delta', must: true },
  { id: 'p3', text: 'epsilon zeta', must: true },
  { id: 'p4', text: words('four', 27), must: true },
  { id: 'p5', text: words('five', 28), must: false },
];

function stateWithDroppedP5(session: Session): void {
  const ledger = createLedger(fivePoints, 100);
  const patched: Ledger = {
    ...ledger,
    elapsedSec: 29,
    paceWpm: 60,
    points: ledger.points.map((point, index) => {
      if (index < 3) return { ...point, status: 'said' };
      if (index === 3) return point;
      return { ...point, status: 'dropped', dropReason: 'time' };
    }),
  };
  (session as unknown as { ledger: Ledger }).ledger = patched;
}

describe('restoring dropped points', () => {
  it('restores point 5 in the exact 71-second, 60-wpm state and agrees with the header', () => {
    const session = new Session(fivePoints, 100, { now: () => 0, log: () => {} });
    stateWithDroppedP5(session);
    expect(clockSummary(session.state)).toContain('16 s early');
    session.tick(0);
    expect(session.state.ledger.points[4].status).toBe('pending');
    expect(session.state.frozen).toContain(fivePoints[4].text);
    expect(session.state.events[0]).toContain('Point 5 restored: there is time');
    expect(clockSummary(session.state)).toContain('16 s early');
  });

  it('does not restore a point the speaker has already passed', () => {
    const sixPoints: PointInput[] = [
      ...fivePoints,
      { id: 'p6', text: words('six', 8), must: false },
    ];
    const session = new Session(sixPoints, 100, { now: () => 0, log: () => {} });
    const ledger = createLedger(sixPoints, 100);
    const patched: Ledger = {
      ...ledger,
      elapsedSec: 29,
      paceWpm: 60,
      points: ledger.points.map((point, index) => {
        if (index < 4) return { ...point, status: 'said' };
        if (index === 4) return { ...point, status: 'dropped', dropReason: 'time' };
        return point;
      }),
    };
    const internal = session as unknown as { ledger: Ledger; order: string[]; frozen: string[] };
    internal.ledger = patched;
    internal.order = ['p6'];
    internal.frozen = [sixPoints[5].text];
    session.tick(0);
    expect(session.state.ledger.points[4].status).toBe('dropped');
    expect(session.state.events.some((event) => event.includes('restored'))).toBe(false);
  });

  it('keeps a recently restored point from being dropped again for 10 seconds', () => {
    let now = 0;
    const session = new Session(fivePoints, 100, { now: () => now, log: () => {} });
    const ledger = createLedger(fivePoints, 40);
    const internal = session as unknown as {
      ledger: Ledger;
      restoredAt: Map<string, number>;
      schedulePlan(): Schedule;
    };
    internal.ledger = {
      ...ledger,
      elapsedSec: 0,
      paceWpm: 60,
      points: ledger.points.map((point, index) => {
        if (index < 3) return { ...point, status: 'said' };
        return point;
      }),
    };
    internal.restoredAt.set('p5', 0);
    const during = internal.schedulePlan();
    expect(during.order).toContain('p5');
    expect(during.drops).not.toContain('p5');
    now = 10001;
    const after = internal.schedulePlan();
    expect(after.drops).toContain('p5');
  });

  it('restores a dropped line that fits when no points remain pending', () => {
    const points: PointInput[] = [
      { id: 'p1', text: 'alpha beta', must: true },
      { id: 'p2', text: words('line', 28), must: false },
    ];
    const session = new Session(points, 60, { now: () => 0, log: () => {} });
    const ledger = createLedger(points, 60);
    const internal = session as unknown as { ledger: Ledger; order: string[]; frozen: string[] };
    internal.ledger = {
      ...ledger,
      elapsedSec: 40,
      paceWpm: 120,
      points: ledger.points.map((point, index) => index === 0
        ? { ...point, status: 'said' as const, credited: true, finished: true }
        : { ...point, status: 'dropped' as const, dropReason: 'must-say' as const }),
    };
    internal.order = [];
    internal.frozen = [];
    session.tick(0);
    expect(session.state.ledger.points[1].status).toBe('pending');
    expect(session.state.frozen[0]).toBe(points[1].text);
    expect(session.state.ended).toBe(false);
  });
});
