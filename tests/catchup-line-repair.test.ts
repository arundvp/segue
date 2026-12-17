import { describe, expect, it } from 'vitest';
import { createLedger } from '../src/ledger';
import { Session } from '../src/session';
import type { CatchUpReply } from '../src/planner';
import { verifyCatchUp, type CatchUpCandidate, type CatchUpPoint } from '../src/verifier';

const ledger = (points: CatchUpPoint[]) =>
  createLedger(points.map(({ id, text, must }) => ({ id, text, must })), 60);

const cand = (lines: Array<[string, string]>, drops: string[] = []): CatchUpCandidate => ({
  lines: lines.map(([id, text]) => ({ id, text })),
  drops,
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('catch-up line length and negation', () => {
  it('passes an unchanged 28-word line', () => {
    const original = 'We do not cut the steps from fourteen to five and the time from nine days to two for the pilot team in the next quarter at all.';
    const points: CatchUpPoint[] = [{ id: 'p1', text: original, must: true, words: 28 }];
    expect(verifyCatchUp(cand([['p1', original]]), ledger(points), points, 30)).toBe('pass');
  });

  it('accepts without as preserving the original negation', () => {
    const original = 'We should not remove a security check or skip the review step.';
    const line = 'We should not skip the review without removing a security check.';
    const points: CatchUpPoint[] = [{ id: 'p1', text: original, must: true, words: 12 }];
    expect(verifyCatchUp(cand([['p1', line]]), ledger(points), points, 12)).toBe('pass');
  });

  it('still fails when the negation clause is dropped', () => {
    const original = 'We should not remove a security check or skip the review step.';
    const line = 'We cut the review step and skip it today.';
    const points: CatchUpPoint[] = [{ id: 'p1', text: original, must: true, words: 12 }];
    expect(verifyCatchUp(cand([['p1', line]]), ledger(points), points, 12)).toBe('negation');
  });
});

describe('catch-up repair call', () => {
  const original = 'We do not remove the security check from the flow today at all ever.';
  const badLine = 'We cut the flow and remove the security check today.';
  const goodLine = 'We cut the flow today without removing a security check ever.';
  const points = [
    { id: 'p1', text: 'frozen one line here now.', must: true },
    { id: 'p2', text: 'frozen two line here now.', must: true },
    { id: 'p3', text: original, must: true },
    { id: 'p4', text: 'The support team wrote down every single step today.', must: false },
  ];
  const reply = (line: string): CatchUpReply => ({
    candidate: { lines: [{ id: 'p3', text: line }], drops: [] },
    model: 'stub', ttftMs: 0, totalMs: 0, outputTokens: 0,
  });

  it('makes one repair call after three failures and logs catch-up repaired', async () => {
    const calls: Array<{ failures?: string[] }> = [];
    const session = new Session(points, 8.8, {
      now: () => 0,
      paceMeasured: true,
      log: () => {},
      catchUpFn: async (input) => {
        calls.push({ failures: input.failures });
        return reply(calls.length <= 3 ? badLine : goodLine);
      },
    });
    session.tick(0);
    await flush();
    expect(calls).toHaveLength(4);
    expect(calls.filter((call) => call.failures !== undefined)).toHaveLength(1);
    expect(calls[3].failures).toContain("negation: p3 lost 'not'");
    expect(session.state.events[0]).toContain('catch-up repaired');
    expect(session.state.keptReason).toBe('');
    expect(session.state.planned).toEqual([{ id: 'p3', text: goodLine, shortened: true }]);
    expect(session.state.ledger.points[3].status).toBe('dropped');
    expect(session.state.ledger.points[3].dropReason).toBe('catch-up');
  });

  it('does not repair when one of the first three candidates passes', async () => {
    const calls: Array<{ failures?: string[] }> = [];
    const session = new Session(points, 8.8, {
      now: () => 0,
      paceMeasured: true,
      log: () => {},
      catchUpFn: async (input) => {
        calls.push({ failures: input.failures });
        return reply(calls.length === 1 ? goodLine : badLine);
      },
    });
    session.tick(0);
    await flush();
    expect(calls).toHaveLength(3);
    expect(calls.some((call) => call.failures !== undefined)).toBe(false);
    expect(session.state.events[0]).toContain('catch-up applied');
    expect(session.state.events[0]).not.toContain('repaired');
  });

  it('tries the repair once and falls back when it also fails', async () => {
    const calls: Array<{ failures?: string[] }> = [];
    const session = new Session(points, 8.8, {
      now: () => 0,
      paceMeasured: true,
      log: () => {},
      catchUpFn: async (input) => {
        calls.push({ failures: input.failures });
        return reply(badLine);
      },
    });
    session.tick(0);
    await flush();
    expect(calls).toHaveLength(4);
    expect(session.state.keptReason).toContain("kept original (negation: p3 lost 'not')");
    expect(session.state.events[0]).toContain('catch-up kept original');
  });
});
describe('catch-up sentence quality', () => {
  const original = 'We cut the steps from fourteen to five and the time from nine days to two without removing a security check.';
  const points: CatchUpPoint[] = [{ id: 'p1', text: original, must: true, words: 21 }];

  it('rejects a semicolon line', () => {
    const line = 'Fourteen to five; nine days to two; security check not removed.';
    expect(verifyCatchUp(cand([['p1', line]]), ledger(points), points, 16)).toBe('sentence');
  });

  it('passes a full spoken sentence', () => {
    expect(verifyCatchUp(cand([['p1', original]]), ledger(points), points, 24)).toBe('pass');
  });

  it('rejects a line with fewer than 8 words', () => {
    const shortPoints: CatchUpPoint[] = [
      { id: 'p1', text: 'We should keep the review step and the security check every day.', must: true, words: 12 },
    ];
    const line = 'We keep the review step every day.';
    expect(verifyCatchUp(cand([['p1', line]]), ledger(shortPoints), shortPoints, 10)).toBe('sentence');
  });

  it('rejects a line that keeps less than 65% of the original non-common words', () => {
    const source = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima';
    const sparse: CatchUpPoint[] = [{ id: 'p1', text: source, must: true, words: 12 }];
    const line = 'alpha bravo charlie delta echo mike november oscar papa';
    expect(verifyCatchUp(cand([['p1', line]]), ledger(sparse), sparse, 14)).toBe('sentence');
  });
});
