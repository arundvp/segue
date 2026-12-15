import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  advanceClock,
  createLedger,
  markSpoken,
  setFrozenLines,
  setPace,
  setState,
  type Ledger,
  type PointInput,
} from '../src/ledger';
import {
  buildPrompt,
  parsePlan,
  plan,
  shouldRewrite,
  type PlannerInput,
} from '../src/planner';

const points: PointInput[] = [
  { id: 'p1', text: 'Open with the number', must: true },
  { id: 'p2', text: 'The detour story', must: false },
  { id: 'p3', text: 'What we cut', must: true },
];

const words = (n: number) => Array(n).fill('word').join(' ');
const line = (id: string, n = 20) => id + '| ' + words(n);

const baseLedger = (): Ledger =>
  setFrozenLines(
    markSpoken(markSpoken(createLedger(points, 40), 'So we started there.'), 'Then it broke.'),
    ['The first frozen line.', 'The second frozen line.'],
  );

const passing = (): string =>
  [line('p1'), line('p3'), line('p2', 18), line('p2', 18), line('p2', 16)].join('\n');

const input = (ledger: Ledger = baseLedger()): PlannerInput => ({
  ledger,
  voiceSample: ['We shipped it in a weekend.', 'Nobody expected that.'],
  currentPlan: [{ kind: 'point', id: 'p1', text: 'keep me' }],
});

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
  it('carries every planner input from the ledger', () => {
    const prompt = buildPrompt(input());
    expect(prompt).toContain('p1 [must-say] Open with the number');
    expect(prompt).toContain('p2 The detour story');
    expect(prompt).toContain('So we started there.');
    expect(prompt).toContain('Then it broke.');
    expect(prompt).toContain('The first frozen line.');
    expect(prompt).toContain('Word budget: 92');
    expect(prompt).toContain('State: ON_SCRIPT');
    expect(prompt).toContain('We shipped it in a weekend.');
    expect(prompt).toContain('bridge|');
    expect(prompt).toContain('never comment on the plan');
    expect(prompt).toContain('tone only');
    expect(prompt).toContain('never invent');
    expect(prompt).toContain('only one bridge line');
  });

  it('leaves out points that are no longer pending', () => {
    const ledger = baseLedger();
    const done = { ...ledger, points: ledger.points.map((p) => (p.id === 'p1' ? { ...p, status: 'said' as const } : p)) };
    expect(buildPrompt(input(done))).not.toContain('Open with the number');
  });
});

describe('parsePlan', () => {
  it('parses bridge, point and drop lines, ignoring blanks', () => {
    const result = parsePlan('bridge| so\n\np1| hello\ndrop| p2\n', baseLedger());
    expect(result).toEqual({
      lines: [
        { kind: 'bridge', text: 'so' },
        { kind: 'point', id: 'p1', text: 'hello' },
        { kind: 'drop', id: 'p2' },
      ],
    });
  });

  it('rejects a line with no pipe', () => {
    expect(parsePlan('just a sentence', baseLedger())).toHaveProperty('error');
  });

  it('rejects an unknown tag', () => {
    expect(parsePlan('p9| hello', baseLedger())).toHaveProperty('error');
  });

  it('rejects a drop naming several ids', () => {
    expect(parsePlan('drop| p2 p3', baseLedger())).toHaveProperty('error');
  });
});

describe('plan', () => {
  it('makes three parallel calls and takes the passing plan closest to budget', async () => {
    const far = [line('p1'), line('p3'), line('p2', 18), line('p2', 18), line('p2', 9)].join('\n');
    const { fn, calls } = fakeFetch([far, passing(), passing()]);
    vi.stubGlobal('fetch', fn);
    const outcome = await plan(input());
    expect(calls).toHaveLength(3);
    expect(calls[0].url).toBe('/plan');
    expect(outcome.kept).toBe(false);
    expect(outcome.repaired).toBe(false);
    expect(outcome.attempts).toBe(3);
    expect(outcome.lines.reduce((n, l) => n + ('text' in l ? l.text.split(' ').length : 0), 0)).toBe(92);
  });

  it('ignores candidates that fail a check', async () => {
    const missingMust = [line('p1'), line('p2', 18), line('p2', 18), line('p2', 18), line('p2', 18)].join('\n');
    const { fn } = fakeFetch([missingMust, passing(), missingMust]);
    vi.stubGlobal('fetch', fn);
    const outcome = await plan(input());
    expect(outcome.kept).toBe(false);
    expect(outcome.lines.filter((l) => l.kind === 'point' && l.id === 'p3')).toHaveLength(1);
  });

  it('makes one repair call naming the failed check, then uses it', async () => {
    const missingMust = [line('p1'), line('p2'), line('p2'), line('p2'), line('p2')].join('\n');
    const { fn, calls } = fakeFetch([missingMust, missingMust, missingMust, passing()]);
    vi.stubGlobal('fetch', fn);
    const outcome = await plan(input());
    expect(calls).toHaveLength(4);
    expect(calls[3].prompt).toContain('must-say');
    expect(outcome.repaired).toBe(true);
    expect(outcome.kept).toBe(false);
    expect(outcome.attempts).toBe(4);
  });

  it('keeps the current plan when the repair fails too', async () => {
    const tooShort = 'p1| ' + words(10);
    const { fn, calls } = fakeFetch([tooShort, tooShort, tooShort, tooShort]);
    vi.stubGlobal('fetch', fn);
    const outcome = await plan(input());
    expect(calls).toHaveLength(4);
    expect(outcome.kept).toBe(true);
    expect(outcome.lines).toEqual(input().currentPlan);
    expect(outcome.failure).toBe('word-budget');
  });

  it('treats unparseable answers as failures and still repairs', async () => {
    const { fn, calls } = fakeFetch(['nonsense', 'nonsense', 'nonsense', 'nonsense']);
    vi.stubGlobal('fetch', fn);
    const outcome = await plan(input());
    expect(calls).toHaveLength(4);
    expect(calls[3].prompt).toContain('parse');
    expect(outcome.kept).toBe(true);
  });

  it('surfaces the exact model API error', async () => {
    const fn = (async () => new Response('upstream exploded', { status: 502 })) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fn);
    await expect(plan(input())).rejects.toThrow(/502.*upstream exploded/);
  });
});

describe('shouldRewrite', () => {
  const plain = () => createLedger(points, 40);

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
    expect(shouldRewrite(plain(), advanceClock(plain(), 30))).toBe(false);
  });
});
