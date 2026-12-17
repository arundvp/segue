import { describe, expect, it } from 'vitest';
import { Session } from '../src/session';
import type { CatchUpReply } from '../src/planner';
import type { CatchUpPoint } from '../src/verifier';

const words = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => prefix + index).join(' ');

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const reply = (model: string, lines: Array<[string, string]>, totalMs = 10, outputTokens = 5): CatchUpReply => ({
  candidate: { lines: lines.map(([id, text]) => ({ id, text })), drops: [] },
  model, ttftMs: 1, totalMs, outputTokens,
});

const P3_ORIGINAL = 'We cut the steps from fourteen to five and the time from nine days to two and the team agreed.';
const P4_ORIGINAL = 'The support team wrote down every step a new customer had to take today.';
const P3_SHORT = 'We cut the steps from fourteen to five and the time from nine days to two agreed.';
const P4_SHORT = 'The support team wrote down every step a customer had to take today.';

describe('catch-up applying', () => {
  it('selects the closest passing candidate, logs each call, applies it and tracks the new wording', async () => {
    const points = [
      { id: 'p1', text: 'Frozen opening line stays here.', must: true },
      { id: 'p2', text: 'Frozen second line stays here.', must: true },
      { id: 'p3', text: P3_ORIGINAL, must: true },
      { id: 'p4', text: P4_ORIGINAL, must: true },
    ];
    const logs: string[] = [];
    let t = 0;
    let calls = 0;
    const candidates = [
      reply('mA', [['p3', P3_SHORT], ['p4', 'The support team wrote down every step today.']], 10, 5),
      reply('mB', [['p3', P3_SHORT], ['p4', 'The support team wrote down every step a customer take today.']], 20, 10),
      reply('mC', [['p3', P3_SHORT], ['p4', P4_SHORT]], 30, 15),
    ];
    const session = new Session(points, 16, {
      now: () => t,
      paceMeasured: true,
      log: (line) => logs.push(line),
      catchUpFn: async () => {
        if (calls === 0) t += 100;
        return candidates[calls++ % candidates.length];
      },
    });
    session.tick(0);
    await flush();
    const state = session.state;
    expect(state.frozen).toEqual([points[0].text, points[1].text]);
    expect(state.planned).toEqual([
      { id: 'p3', text: P3_SHORT, shortened: true },
      { id: 'p4', text: P4_SHORT, shortened: true },
    ]);
    expect(state.model).toBe('mC');
    expect(state.caughtUpMs).toBe(100);
    expect(state.keptReason).toBe('');
    expect(state.events[0]).toContain('catch-up applied (normal, 2 lines shortened, 100 ms, mC)');
    expect(state.events[0]).toContain('shortened: p3="' + P3_SHORT + '"; p4="' + P4_SHORT + '"');
    expect(logs).toHaveLength(3);
    const parsed = logs.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(parsed.find((entry) => entry.model === 'mC')).toMatchObject({
      model: 'mC', ttftMs: 1, totalMs: 30, outputTokens: 15, tokensPerSecond: 500,
    });
    session.hear(P3_SHORT.split(' '));
    expect(session.state.ledger.points[2].status).toBe('said');
  });

  it('falls back to the plain-code schedule when all three candidates fail', async () => {
    const p3 = 'We cut fourteen steps and saved nine days ' + words('w', 37);
    const points = [
      { id: 'p1', text: 'f1', must: true },
      { id: 'p2', text: 'f2', must: true },
      { id: 'p3', text: p3, must: true },
    ];
    const bad = reply('m', [['p3', words('w', 20)]]);
    const logs: string[] = [];
    const session = new Session(points, 12.8, {
      now: () => 0, paceMeasured: true, log: (line) => logs.push(line),
      catchUpFn: async () => bad,
    });
    session.tick(0);
    await flush();
    expect(session.state.keptReason).toBe("kept original (numbers: p3 lost 'fourteen')");
    expect(session.state.caughtUpMs).toBeNull();
    expect(session.state.planned).toEqual([{ id: 'p3', text: p3 }]);
    expect(session.state.ledger.points.every((point) => point.status === 'pending')).toBe(true);
    const logged = logs.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(logged.some((entry) => entry.check === 'numbers' && entry.pointId === 'p3' && entry.token === 'fourteen')).toBe(true);
    expect(session.state.events[0]).toContain("catch-up kept original (numbers: p3 lost 'fourteen')");
  });

  it('logs the point id, check name and offending token when one candidate fails', async () => {
    const points = [
      { id: 'p1', text: 'Frozen opening line stays here.', must: true },
      { id: 'p2', text: 'Frozen second line stays here.', must: true },
      { id: 'p3', text: P3_ORIGINAL, must: true },
      { id: 'p4', text: P4_ORIGINAL, must: true },
    ];
    const logs: string[] = [];
    let calls = 0;
    const bad = reply('bad', [['p3', 'We cut the steps.'], ['p4', P4_ORIGINAL]]);
    const good = reply('good', [['p3', P3_SHORT], ['p4', P4_SHORT]]);
    const session = new Session(points, 16, {
      now: () => 0, paceMeasured: true, log: (line) => logs.push(line),
      catchUpFn: async () => (calls++ === 0 ? bad : good),
    });
    session.tick(0);
    await flush();
    expect(session.state.keptReason).toBe('');
    expect(session.state.model).toBe('good');
    const failed = logs.map((line) => JSON.parse(line) as Record<string, unknown>).find((entry) => entry.check === 'numbers');
    expect(failed).toMatchObject({ check: 'numbers', pointId: 'p3', token: 'fourteen' });
  });

  it('starts a later catch-up from the original text, not the shortened line', async () => {
    const original = Array(30).fill('alpha').join(' ');
    const shortened = Array(20).fill('alpha').join(' ');
    const points = [
      { id: 'p1', text: 'frozen one line here now.', must: true },
      { id: 'p2', text: 'frozen two line here now.', must: true },
      { id: 'p3', text: original, must: true },
      { id: 'p4', text: original, must: true },
    ];
    const seen: CatchUpPoint[][] = [];
    let calls = 0;
    let t = 0;
    const session = new Session(points, 21.6, {
      now: () => t, paceMeasured: true, log: () => {},
      catchUpFn: async (input) => {
        if (calls === 0) seen.push(input.points);
        calls += 1;
        if (calls <= 3) return reply('m', [['p3', shortened], ['p4', shortened]]);
        seen.push(input.points);
        return reply('m', []);
      },
    });
    session.tick(0);
    await flush();
    expect(session.state.planned[0]).toEqual({ id: 'p3', text: shortened, shortened: true });
    t = 20000;
    session.tick(3.6);
    await flush();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[seen.length - 1].find((point) => point.id === 'p3')?.text).toBe(original);
  });
});
describe('catch-up minimum mode', () => {
  it('drops optional points and shortens must-say lines to 12 words', async () => {
    const points = [
      { id: 'p1', text: 'Frozen opening line stays here.', must: true },
      { id: 'p2', text: 'Frozen second line stays here.', must: true },
      { id: 'p3', text: P3_ORIGINAL, must: true },
      { id: 'p4', text: P4_ORIGINAL, must: false },
    ];
    const line = 'We cut steps from 14 to 5 and 9 days to 2.';
    const seen: Array<{ points: CatchUpPoint[]; budget: number }> = [];
    const session = new Session(points, 7.2, {
      now: () => 0,
      paceMeasured: true,
      log: () => {},
      catchUpFn: async (input) => {
        seen.push(input);
        return reply('m', [['p3', line]]);
      },
    });
    session.tick(0);
    await flush();
    expect(seen[0].budget).toBe(8);
    expect(seen[0].points.map((point) => point.id)).toEqual(['p3']);
    expect(session.state.frozen).toEqual([points[0].text, points[1].text]);
    expect(session.state.planned).toEqual([{ id: 'p3', text: line, shortened: true }]);
    expect(session.state.ledger.points[3].status).toBe('dropped');
    expect(session.state.events[0]).toContain('catch-up applied (minimum, 1 lines shortened');
    expect(session.state.events[0]).toContain('shortened: p3="' + line + '"');
    expect(session.state.events[0]).toContain('dropped: p4');
    session.hear(P4_ORIGINAL.split(' '));
    expect(session.state.ledger.points[3].status).toBe('dropped');
    expect(session.state.ledger.points[3].credited).toBe(false);
  });
});
