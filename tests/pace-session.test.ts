import { describe, expect, it } from 'vitest';
import { Session } from '../src/session';
import { DEMO_POINTS } from '../src/ui-demo';
import { clockSummary } from '../src/ui-format';
import type { CatchUpReply } from '../src/planner';

const words = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => prefix + index).join(' ');

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const emptyReply = async (): Promise<CatchUpReply> => ({
  candidate: { lines: [], drops: [] },
  model: 'stub', ttftMs: 0, totalMs: 0, outputTokens: 0,
});

const bridge = async () => ({ text: 'So back to the point.', model: 'stub', ttftMs: 0, totalMs: 0, ok: true });

async function readAt(session: Session, text: string, wpm: number): Promise<void> {
  const interval = 60 / wpm;
  for (const word of text.split(/\s+/).filter(Boolean)) {
    session.hear([word]);
    session.tick(interval);
    await flush();
  }
}

describe('speaking-time pace in the live session', () => {
  it('does not drop points after a twelve-second pause between lines 1 and 2', async () => {
    const points = [
      { id: 'p1', text: words('first', 35), must: true },
      { id: 'p2', text: words('second', 49), must: false },
      { id: 'p3', text: words('third', 49), must: false },
      { id: 'p4', text: words('mustsay', 60), must: true },
      { id: 'p5', text: words('later', 60), must: false },
    ];
    const session = new Session(points, 120, {
      log: () => {},
      bridgeFn: bridge,
      catchUpFn: emptyReply,
    });
    await readAt(session, points[0].text, 150);
    expect(session.state.ledger.points[0].status).toBe('said');
    session.tick(12);
    await flush();
    await readAt(session, points[1].text, 150);
    await readAt(session, points[2].text, 150);
    const state = session.state;
    expect(state.ledger.points.some((point) => point.status === 'dropped')).toBe(false);
    expect(state.ledger.points[3].status).toBe('pending');
    expect(state.ledger.points[4].status).toBe('pending');
    expect(state.readingLines.map((line) => line.id)).toEqual(['p4', 'p5']);
  });

  it('keeps pace near 150 and stays ahead after a cut and a five-second pause', async () => {
    const session = new Session(DEMO_POINTS, 120, {
      log: () => {},
      bridgeFn: bridge,
      catchUpFn: emptyReply,
    });
    await readAt(session, DEMO_POINTS[0].text, 150);
    session.cutTarget(60);
    session.tick(5);
    await flush();
    expect(session.state.ledger.targetSec).toBe(60);
    expect(Math.abs(session.state.ledger.paceWpm - 150)).toBeLessThanOrEqual(15);
    expect(clockSummary(session.state)).not.toContain('behind');
    await readAt(session, DEMO_POINTS[1].text, 150);
    expect(Math.abs(session.state.ledger.paceWpm - 150)).toBeLessThanOrEqual(15);
    expect(clockSummary(session.state)).not.toContain('behind');
  });

  it('still drops points and triggers catch-up for a steady 90 wpm speaker', async () => {
    const session = new Session(DEMO_POINTS, 60, {
      log: () => {},
      bridgeFn: bridge,
      catchUpFn: emptyReply,
    });
    const script = DEMO_POINTS.flatMap((point) => point.text.split(/\s+/).filter(Boolean));
    for (const word of script) {
      session.hear([word]);
      session.tick(60 / 90);
      if (session.catchUpCount > 0) {
        await flush();
        break;
      }
    }
    expect(session.catchUpCount).toBeGreaterThanOrEqual(1);
    expect(session.state.ledger.points.some((point) => point.status === 'dropped')).toBe(true);
  });

  it('marks the session paused after three seconds without words', () => {
    const session = new Session(DEMO_POINTS, 60, { log: () => {} });
    session.tick(1);
    session.hear(['Last']);
    session.tick(2.9);
    expect(session.state.paused).toBe(false);
    session.tick(0.2);
    expect(session.state.paused).toBe(true);
  });
});
