import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { countWords, createLedger, type Ledger } from '../src/ledger';
import { Session } from '../src/session';
import { DEMO_POINTS } from '../src/ui-demo';
import { clockSummary } from '../src/ui-format';
import type { CatchUpReply } from '../src/planner';

const words = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => prefix + index).join(' ');

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const reply = (lines: Array<[string, string]>): CatchUpReply => ({
  candidate: { lines: lines.map(([id, text]) => ({ id, text })), drops: [] },
  model: 'stub', ttftMs: 1, totalMs: 10, outputTokens: 5,
});

const SHORT_P2 = 'The support team wrote down every step a new customer had to take, then compared notes.';
const SHORT_P4 = 'We cut steps fourteen to five time nine days to two without removing security check.';

describe('catch-up and the Next line', () => {
  it('uses one reading column instead of separate Now, Next and Coming up zones', () => {
    const html = readFileSync(fileURLToPath(new URL('../index.html', import.meta.url)), 'utf8');
    expect(html).not.toContain('Next · locked');
    expect(html).not.toContain('id="now-block"');
    expect(html).not.toContain('id="next-block"');
    expect(html).not.toContain('id="coming-block"');
    expect(html).toContain('id="reading-track"');
    expect(html).toContain('id="top-band"');
    expect(html).toContain('id="dropped-card"');
  });

  it('shortens an unstarted Next must-say line after a guard drop even when the raw budget is not over by 10%', async () => {
    const points = [
      { id: 'p1', text: words('opening', 10), must: true },
      { id: 'p2', text: words('current', 21), must: false },
      { id: 'p3', text: words('skipped', 10), must: false },
      { id: 'p4', text: words('mustsay', 22), must: true },
      { id: 'p5', text: words('later', 10), must: false },
    ];
    const shortP4 = words('mustsay', 20);
    const make = async (guardDropped: boolean) => {
      const session = new Session(points, 43.2, {
        now: () => 0,
        paceMeasured: true,
        log: () => {},
        catchUpFn: async () => reply([['p4', shortP4]]),
      });
      const base = createLedger(points, 43.2);
      const ledger: Ledger = {
        ...base,
        elapsedSec: 19,
        paceWpm: 102,
        points: base.points.map((point, index) => {
          if (index === 0) return { ...point, status: 'said' as const, credited: true, finished: true };
          if (index === 2 || index === 4) {
            return { ...point, status: 'dropped' as const, dropReason: 'must-say' as const };
          }
          return point;
        }),
      };
      const internal = session as unknown as {
        ledger: Ledger;
        order: string[];
        frozen: string[];
        guardDropped: boolean;
      };
      internal.ledger = ledger;
      internal.order = ['p2', 'p4'];
      internal.frozen = [points[1].text, points[3].text];
      internal.guardDropped = guardDropped;
      session.tick(0);
      await flush();
      return session;
    };

    const withoutGuard = await make(false);
    expect(withoutGuard.catchUpCount).toBe(0);

    const session = await make(true);
    const state = session.state;
    expect(session.catchUpCount).toBe(1);
    expect(state.ledger.points[3].text).toBe(shortP4);
    expect(state.frozen).toEqual([points[1].text, shortP4]);
    expect(state.nextShortened).toEqual({ originalWords: 22, currentWords: 20 });
    expect(clockSummary(state)).not.toContain('behind');
  });

  it('leaves Next unchanged when the speaker starts it while the catch-up reply is in flight', async () => {
    const points = [
      { id: 'p1', text: words('opening', 10), must: true },
      { id: 'p2', text: words('previous', 10), must: true },
      { id: 'p3', text: words('current', 20), must: true },
      { id: 'p4', text: words('next', 28), must: true },
    ];
    const shortP4 = words('next', 20);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const session = new Session(points, 43.2, {
      now: () => 0,
      paceMeasured: true,
      log: () => {},
      catchUpFn: async () => {
        await gate;
        return reply([['p4', shortP4]]);
      },
    });
    const base = createLedger(points, 43.2);
    const ledger: Ledger = {
      ...base,
      elapsedSec: 19,
      paceWpm: 102,
      points: base.points.map((point, index) =>
        index < 2 ? { ...point, status: 'said' as const, credited: true, finished: true } : point,
      ),
    };
    const internal = session as unknown as {
      ledger: Ledger;
      align: { position: number; unmatched: number; recent: Array<number | null>; matched: number[] };
    };
    internal.ledger = ledger;
    internal.align = { position: 40, unmatched: 0, recent: [], matched: [] };
    session.tick(0);
    expect(session.catchUpCount).toBe(1);
    session.hear(['next0']);
    release();
    await flush();
    const state = session.state;
    expect(state.ledger.points[3].text).toBe(points[3].text);
    expect(state.frozen).toEqual([points[2].text, points[3].text]);
    expect(state.nextShortened).toBeUndefined();
  });

  it('never changes Now when the line was Next at request time and became Now before the reply arrived', async () => {
    let now = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const session = new Session(DEMO_POINTS, 120, {
      now: () => now,
      log: () => {},
      paceMeasured: true,
      catchUpFn: async () => {
        await gate;
        return reply([['p2', SHORT_P2], ['p4', SHORT_P4]]);
      },
    });
    session.tick(15);
    (session as unknown as { ledger: Ledger }).ledger = {
      ...session.state.ledger,
      paceWpm: 102,
    };
    for (const word of DEMO_POINTS[0].text.split(/\s+/).slice(0, 19)) session.hear([word]);
    session.cutTarget(60);
    session.tick(1);
    session.tick(1);
    now = 19000;
    release();
    await flush();
    const state = session.state;
    expect(state.ledger.points[0].status).toBe('said');
    expect(state.ledger.points[1].text).toBe(DEMO_POINTS[1].text);
    expect(state.ledger.points[2].status).toBe('dropped');
    expect(state.ledger.points[3].text).toBe(SHORT_P4);
    expect(state.frozen).toEqual([DEMO_POINTS[1].text, SHORT_P4]);
    expect(state.nextShortened).toEqual({
      originalWords: countWords(DEMO_POINTS[3].text),
      currentWords: countWords(SHORT_P4),
    });
  });
});
