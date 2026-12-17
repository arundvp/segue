import { describe, expect, it } from 'vitest';
import { createLedger, setPace } from '../src/ledger';
import { catchUpRequest } from '../src/catchup';
import { Session } from '../src/session';
import { buildCatchUpPrompt, type CatchUpReply } from '../src/planner';
import type { CatchUpPoint } from '../src/verifier';

const words = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => prefix + index).join(' ');

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const P3_ORIGINAL = 'We cut the steps from fourteen to five and the time from nine days to two and the team agreed.';
const P4_ORIGINAL = 'The support team wrote down every step a new customer had to take today.';
const P3_SHORT = 'We cut the steps from fourteen to five and the time from nine days to two agreed.';
const P4_SHORT = 'The support team wrote down every step a customer had to take.';

const reply = (model: string, lines: Array<[string, string]>): CatchUpReply => ({
  candidate: { lines: lines.map(([id, text]) => ({ id, text })), drops: [] },
  model, ttftMs: 1, totalMs: 10, outputTokens: 5,
});

describe('catch-up budgeting in plain code', () => {
  it('drops optional points from the end to get within 35% of the budget, then caps each line', () => {
    const points = [
      { id: 'p1', text: 'f1', must: true },
      { id: 'p2', text: 'f2', must: true },
      { id: 'p3', text: words('a', 30), must: true },
      { id: 'p4', text: words('b', 25), must: false },
      { id: 'p5', text: words('c', 10), must: false },
    ];
    const ledger = setPace(createLedger(points, 60), 50);
    const request = catchUpRequest(ledger, ['p1', 'p2', 'p3', 'p4', 'p5'], ['f1', 'f2'], new Map());
    expect(request.budget).toBe(48);
    expect(request.dropIds).toEqual(['p5']);
    expect(request.eligible.map((point) => point.id)).toEqual(['p3', 'p4']);
    expect(request.eligible.map((point) => point.cap)).toEqual([26, 21]);
  });

  it('applies the plain-plan drops before calling the model', async () => {
    const points = [
      { id: 'p1', text: 'f1', must: true },
      { id: 'p2', text: 'f2', must: true },
      { id: 'p3', text: words('a', 30), must: true },
      { id: 'p4', text: words('b', 25), must: false },
      { id: 'p5', text: words('c', 10), must: false },
    ];
    let seenIds: string[] = [];
    let droppedBeforeCall = false;
    let session: Session;
    session = new Session(points, 20, {
      now: () => 0,
      paceMeasured: true,
      log: () => {},
      catchUpFn: async (input) => {
        if (seenIds.length === 0) {
          seenIds = input.points.map((point) => point.id);
          droppedBeforeCall = session.state.ledger.points.find((point) => point.id === 'p5')?.status === 'dropped';
        }
        return reply('m', []);
      },
    });
    session.tick(0);
    await flush();
    expect(seenIds).toEqual(['p3', 'p4']);
    expect(droppedBeforeCall).toBe(true);
  });
});

describe('catch-up partial success and repair', () => {
  const points = [
    { id: 'p1', text: 'Frozen opening line stays here.', must: true },
    { id: 'p2', text: 'Frozen second line stays here.', must: true },
    { id: 'p3', text: P3_ORIGINAL, must: true },
    { id: 'p4', text: P4_ORIGINAL, must: true },
  ];

  it('keeps a failed must-say line original while applying a passing line', async () => {
    let calls = 0;
    const session = new Session(points, 16, {
      now: () => 0,
      paceMeasured: true,
      log: () => {},
      catchUpFn: async () => {
        calls += 1;
        return reply('m', [['p3', P3_SHORT], ['p4', P4_ORIGINAL]]);
      },
    });
    session.tick(0);
    await flush();
    expect(calls).toBe(4);
    expect(session.state.caughtUpMs).not.toBeNull();
    expect(session.state.keptReason).toBe('');
    expect(session.state.planned).toEqual([
      { id: 'p3', text: P3_SHORT, shortened: true },
      { id: 'p4', text: P4_ORIGINAL },
    ]);
    expect(session.state.events[0]).toContain('catch-up applied');
  });

  it('repairs only failed lines and quotes the cap and count', async () => {
    const calls: Array<{ ids: string[]; failures?: string[] }> = [];
    const session = new Session(points, 16, {
      now: () => 0,
      paceMeasured: true,
      log: () => {},
      catchUpFn: async (input) => {
        calls.push({ ids: input.points.map((point) => point.id), failures: input.failures });
        if (input.failures) return reply('repair', [['p4', P4_SHORT]]);
        return reply('first', [['p3', P3_SHORT], ['p4', P4_ORIGINAL]]);
      },
    });
    session.tick(0);
    await flush();
    expect(calls).toHaveLength(4);
    expect(calls[3].ids).toEqual(['p4']);
    expect(calls[3].failures).toContain('budget: p4 has 14 words, cap is 12');
    expect(session.state.planned).toEqual([
      { id: 'p3', text: P3_SHORT, shortened: true },
      { id: 'p4', text: P4_SHORT, shortened: true },
    ]);
    expect(session.state.events[0]).toContain('catch-up repaired');
  });

  it('drops optional lines from the end when the accepted set still exceeds the budget', async () => {
    const optionalPoints = [
      points[0],
      points[1],
      points[2],
      { ...points[3], must: false },
    ];
    const session = new Session(optionalPoints, 16, {
      now: () => 0,
      paceMeasured: true,
      log: () => {},
      catchUpFn: async (input) => {
        if (input.failures) return reply('repair', [['p4', P4_ORIGINAL]]);
        return reply('first', [['p3', P3_SHORT], ['p4', P4_ORIGINAL]]);
      },
    });
    session.tick(0);
    await flush();
    expect(session.state.planned).toEqual([{ id: 'p3', text: P3_SHORT, shortened: true }]);
    const p4 = session.state.ledger.points.find((point) => point.id === 'p4');
    expect(p4?.status).toBe('dropped');
    expect(p4?.dropReason).toBe('catch-up');
    expect(session.state.events[0]).toContain('dropped: p4');
  });
});

describe('catch-up prompt caps', () => {
  it('lists each point with its own max-word cap', () => {
    const capped: CatchUpPoint[] = [
      { id: 'p3', text: P3_ORIGINAL, must: true, words: 20, cap: 18 },
      { id: 'p4', text: P4_ORIGINAL, must: true, words: 14, cap: 12 },
    ];
    const prompt = buildCatchUpPrompt(capped, 30);
    expect(prompt).toContain('p3 | max 18 words | ' + P3_ORIGINAL);
    expect(prompt).toContain('p4 | max 12 words | ' + P4_ORIGINAL);
  });
});
