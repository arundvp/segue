import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLedger, setPace, setState, type Ledger, type PointInput } from '../src/ledger';
import { buildPrompt, parsePlan, plan, shouldRewrite, type PlannerInput } from '../src/planner';

const input: PointInput[] = [
  { id: 'p1', text: 'Open with the number', must: true },
  { id: 'p2', text: 'The detour story', must: false },
  { id: 'p3', text: 'What we cut', must: true },
  { id: 'p4', text: 'The ask', must: false },
];
const ledger = () => createLedger(input, 40);

const plannerInput = (led: Ledger = ledger()): PlannerInput => ({ ledger: led, planUrl: '/plan' });

function fakeFetch(bodies: string[]) {
  const calls: Array<{ url: string; prompt: string }> = [];
  let index = 0;
  const fn = (async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), prompt: JSON.parse(String(init?.body)).prompt });
    const text = bodies[Math.min(index, bodies.length - 1)];
    index += 1;
    return new Response(
      JSON.stringify({ text, model: 'auto-x', ttftMs: 5, totalMs: 9, outputTokens: 11 }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as unknown as typeof fetch;
  return { fn, calls };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('buildPrompt', () => {
  it('lists pending points with must-say flags and word counts', () => {
    const prompt = buildPrompt(plannerInput());
    expect(prompt).toContain('p1 [must-say] (4 words) Open with the number');
    expect(prompt).toContain('p2 (3 words) The detour story');
    expect(prompt).toContain('Word budget: 100');
    expect(prompt).toContain('State: ON_SCRIPT');
  });

  it('shows the reply format and forbids invention', () => {
    const prompt = buildPrompt(plannerInput());
    expect(prompt).toContain('plan|');
    expect(prompt).toContain('drop|');
    expect(prompt).toContain('Never invent or change any words');
  });
});

describe('parsePlan', () => {
  it('parses plan and drop lines, ignoring blanks', () => {
    expect(parsePlan('plan| p3 p1\n\ndrop| p2\n', ledger())).toEqual({
      schedule: { order: ['p1', 'p3'], drops: ['p2'] },
    });
  });

  it('keeps script order even when the model lists ids backwards', () => {
    expect(parsePlan('plan| p4 p2', ledger())).toEqual({
      schedule: { order: ['p2', 'p4'], drops: [] },
    });
  });

  it('rejects a missing plan line, unknown tag, unknown id and duplicates', () => {
    expect(parsePlan('drop| p2', ledger())).toHaveProperty('error');
    expect(parsePlan('keep| p1', ledger())).toHaveProperty('error');
    expect(parsePlan('plan| p9', ledger())).toHaveProperty('error');
    expect(parsePlan('plan| p1 p1', ledger())).toHaveProperty('error');
    expect(parsePlan('plan| p1\ndrop| p1', ledger())).toHaveProperty('error');
  });
});

describe('plan', () => {
  it('makes one call and returns the verified schedule', async () => {
    const { fn, calls } = fakeFetch(['plan| p1 p3 p2 p4']);
    vi.stubGlobal('fetch', fn);
    const outcome = await plan(plannerInput());
    expect(calls).toHaveLength(1);
    expect(outcome.kept).toBe(false);
    expect(outcome.repaired).toBe(false);
    expect(outcome.attempts).toBe(1);
    expect(outcome.schedule.order).toEqual(['p1', 'p2', 'p3', 'p4']);
  });

  it('makes one repair call naming the failed check, then uses it', async () => {
    const { fn, calls } = fakeFetch(['plan| p1 p2 p4', 'plan| p1 p3 p2']);
    vi.stubGlobal('fetch', fn);
    const outcome = await plan(plannerInput(createLedger(input, 4)));
    expect(calls).toHaveLength(2);
    expect(calls[1].prompt).toContain('must-say');
    expect(outcome.repaired).toBe(true);
    expect(outcome.kept).toBe(false);
    expect(outcome.attempts).toBe(2);
    expect(outcome.schedule.order).toEqual(['p1', 'p2', 'p3']);
  });

  it('reports kept when the repair fails too', async () => {
    const { fn, calls } = fakeFetch(['plan| p1 p2 p4', 'plan| p1 p2 p4']);
    vi.stubGlobal('fetch', fn);
    const outcome = await plan(plannerInput(createLedger(input, 4)));
    expect(calls).toHaveLength(2);
    expect(outcome.kept).toBe(true);
    expect(outcome.failure).toBe('must-say');
  });

  it('surfaces the exact model API error', async () => {
    const fn = (async () => new Response('upstream exploded', { status: 502 })) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fn);
    await expect(plan(plannerInput())).rejects.toThrow(/502.*upstream exploded/);
  });
});

describe('shouldRewrite', () => {
  const plain = () => createLedger(input, 40);

  it('fires when the state becomes OFF_SCRIPT or SKIPPED', () => {
    expect(shouldRewrite(plain(), setState(plain(), 'OFF_SCRIPT'))).toBe(true);
    expect(shouldRewrite(plain(), setState(plain(), 'SKIPPED'))).toBe(true);
  });

  it('stays quiet for unchanged states', () => {
    expect(shouldRewrite(plain(), plain())).toBe(false);
  });

  it('fires when pace drift moves the budget by more than ten percent', () => {
    expect(shouldRewrite(plain(), setPace(plain(), 120))).toBe(true);
  });

  it('stays quiet at exactly ten percent', () => {
    expect(shouldRewrite(plain(), setPace(plain(), 135))).toBe(false);
  });

  it('ignores time alone, since only pace drift should trigger', () => {
    const base = plain();
    expect(shouldRewrite(base, { ...base, elapsedSec: 30 })).toBe(false);
  });
});
