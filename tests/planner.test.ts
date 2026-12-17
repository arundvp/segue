import { describe, expect, it } from 'vitest';
import { createLedger, setPace, setState, type PointInput } from '../src/ledger';
import { vi, afterEach } from 'vitest';
import { buildBridgePrompt, requestBridge, resetReasoningPreference, schedule, shouldRewrite } from '../src/planner';

const input: PointInput[] = [
  { id: 'p1', text: 'Open with the number', must: true },
  { id: 'p2', text: 'The detour story', must: false },
  { id: 'p3', text: 'What we cut', must: true },
  { id: 'p4', text: 'The ask today', must: false },
];

describe('schedule', () => {
  it('keeps script order when everything fits', () => {
    const result = schedule(createLedger(input, 40));
    expect(result.order).toEqual(['p1', 'p2', 'p3', 'p4']);
    expect(result.drops).toEqual([]);
  });

  it('drops optional points from the end until the words fit', () => {
    const result = schedule(createLedger(input, 2));
    expect(result.order).toEqual(['p1', 'p3']);
    expect(result.drops).toEqual(['p2', 'p4']);
  });

  it('never drops a must-say point', () => {
    const result = schedule(createLedger(input, 0));
    expect(result.order).toEqual(['p1', 'p3']);
    expect(result.drops).not.toContain('p1');
    expect(result.drops).not.toContain('p3');
  });

  it('leaves out points that are already said', () => {
    const ledger = createLedger(input, 40);
    const said = { ...ledger, points: ledger.points.map((p) => (p.id === 'p1' ? { ...p, status: 'said' as const } : p)) };
    expect(schedule(said).order).toEqual(['p2', 'p3', 'p4']);
  });
});

describe('bridge', () => {
  it('builds a prompt with the spoken lines and the next point', () => {
    const prompt = buildBridgePrompt(['we were talking about detours'], 'What we cut');
    expect(prompt).toContain('we were talking about detours');
    expect(prompt).toContain('What we cut');
    expect(prompt).toContain('at most 22 words');
    expect(prompt).toContain('ordinary connecting words');
    expect(prompt).toContain('do not introduce new names, numbers or facts');
    expect(prompt).toContain('trailing dash');
  });

  it('accepts a verified bridge reply', async () => {
    const fake = (async () =>
      new Response(
        JSON.stringify({ text: 'So the detour brings us back to the next point.', model: 'm', ttftMs: 3, totalMs: 4 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fake);
    const outcome = await requestBridge({
      ledger: createLedger(input, 40),
      spoken: [],
      nextText: 'What we cut',
    });
    expect(outcome.ok).toBe(true);
    expect(outcome.model).toBe('m');
  });

  it('rejects a bridge that invents a name', async () => {
    const fake = (async () =>
      new Response(
        JSON.stringify({ text: 'That is what Priya said about the ask.', model: 'm', ttftMs: 3, totalMs: 4 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fake);
    const outcome = await requestBridge({
      ledger: createLedger(input, 40),
      spoken: [],
      nextText: 'What we cut',
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.failure).toBe('new name');
  });

  it('sends reasoning none with max_tokens 120, retries a 400 with low and remembers it', async () => {
    resetReasoningPreference();
    const bodies: Array<Record<string, unknown>> = [];
    let calls = 0;
    const fake = (async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      calls += 1;
      if (calls === 1) return new Response('reasoning unsupported', { status: 400 });
      return new Response(
        JSON.stringify({ text: 'So the detour brings us back to the next point.', model: 'm', ttftMs: 1, totalMs: 2, outputTokens: 8, reasoningTokens: 0, contentTokens: 8 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fake);
    const bridgeInput = { ledger: createLedger(input, 40), spoken: [], nextText: 'What we cut' };
    expect((await requestBridge(bridgeInput)).ok).toBe(true);
    expect(bodies[0]).toMatchObject({ reasoning_effort: 'none', max_tokens: 120 });
    expect(bodies[1]).toMatchObject({ reasoning_effort: 'low', max_tokens: 120 });
    expect((await requestBridge(bridgeInput)).ok).toBe(true);
    expect(bodies[2]).toMatchObject({ reasoning_effort: 'low', max_tokens: 120 });
    resetReasoningPreference();
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetReasoningPreference();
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

  it('ignores time alone', () => {
    const base = plain();
    expect(shouldRewrite(base, { ...base, elapsedSec: 30 })).toBe(false);
  });
});
