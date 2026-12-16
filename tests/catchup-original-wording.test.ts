import { describe, expect, it } from 'vitest';
import { Session } from '../src/session';
import type { CatchUpReply } from '../src/planner';

const P3_ORIGINAL = 'We cut the steps from fourteen to five and the time from nine days to two and the team agreed.';
const P4_ORIGINAL = 'The support team wrote down every step a new customer had to take today.';
const P3_SHORT = 'We cut the steps from fourteen to five and the time from nine days to two agreed.';
const P4_SHORT = 'The support team wrote down every step a customer had to take today.';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('catch-up matching original wording', () => {
  it('credits point 4 and stays on script when the speaker reads the original text', async () => {
    const points = [
      { id: 'p1', text: 'Frozen opening line stays here.', must: true },
      { id: 'p2', text: 'Frozen second line stays here.', must: true },
      { id: 'p3', text: P3_ORIGINAL, must: true },
      { id: 'p4', text: P4_ORIGINAL, must: true },
    ];
    const reply: CatchUpReply = {
      candidate: { lines: [{ id: 'p3', text: P3_SHORT }, { id: 'p4', text: P4_SHORT }], drops: [] },
      model: 'stub', ttftMs: 0, totalMs: 0, outputTokens: 0,
    };
    const session = new Session(points, 16, {
      now: () => 0,
      paceMeasured: true,
      log: () => {},
      bridgeFn: async () => ({ text: 'So back to the point.', model: 'stub', ttftMs: 0, totalMs: 0, ok: true }),
      catchUpFn: async () => reply,
    });
    session.tick(0);
    await flush();
    expect(session.state.planned).toEqual([
      { id: 'p3', text: P3_SHORT, shortened: true },
      { id: 'p4', text: P4_SHORT, shortened: true },
    ]);
    for (const point of points) {
      session.hear(point.text.split(' '));
      await flush();
    }
    expect(session.state.ledger.points[3].status).toBe('said');
    expect(session.state.ledger.state).toBe('ON_SCRIPT');
    expect(session.state.bridge).toBe('');
    expect(session.state.events.some((event) => event.includes('bridge shown'))).toBe(false);
  });
});