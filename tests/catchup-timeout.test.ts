import { describe, expect, it } from 'vitest';
import { Session } from '../src/session';
import type { CatchUpReply } from '../src/planner';

const P3_ORIGINAL = 'We cut the steps from fourteen to five and the time from nine days to two and the team agreed.';
const P4_ORIGINAL = 'The support team wrote down every step a new customer had to take today.';
const LATE_LINE = 'We cut the steps from fourteen to five and the time from nine days to two and the team.';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('catch-up timeout', () => {
  it('applies the plain-code plan on timeout and discards a late result', async () => {
    const points = [
      { id: 'p1', text: 'Frozen opening line stays here.', must: true },
      { id: 'p2', text: 'Frozen second line stays here.', must: true },
      { id: 'p3', text: P3_ORIGINAL, must: true },
      { id: 'p4', text: P4_ORIGINAL, must: false },
    ];
    let resolveLate!: (reply: CatchUpReply) => void;
    const late = new Promise<CatchUpReply>((resolve) => {
      resolveLate = resolve;
    });
    const session = new Session(points, 16, {
      now: () => 0,
      paceMeasured: true,
      log: () => {},
      catchUpTimeoutMs: 25,
      catchUpFn: async () => late,
    });
    session.tick(0);
    await wait(60);
    expect(session.state.events[0]).toContain('catch-up timed out, used plain plan');
    expect(session.state.planned).toEqual([{ id: 'p3', text: P3_ORIGINAL }]);
    expect(session.state.ledger.points[3].status).toBe('dropped');
    expect(session.state.ledger.points[3].dropReason).toBe('time');
    resolveLate({
      candidate: { lines: [{ id: 'p3', text: LATE_LINE }], drops: [] },
      model: 'late-model', ttftMs: 1, totalMs: 2, outputTokens: 10,
    });
    await wait(30);
    expect(session.state.planned).toEqual([{ id: 'p3', text: P3_ORIGINAL }]);
    expect(session.state.model).toBe('');
    expect(session.state.keptReason).toBe('');
  });
});
