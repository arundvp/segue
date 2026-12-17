import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildCatchUpPrompt,
  parseCatchUpReply,
  requestCatchUpCandidate,
  resetReasoningPreference,
  tokensPerSecond,
} from '../src/planner';
import type { CatchUpPoint } from '../src/verifier';

const points: CatchUpPoint[] = [
  { id: 'p3', text: 'We cut the steps from fourteen to five.', must: true, words: 8 },
  { id: 'p4', text: 'The support team wrote down every step.', must: false, words: 7 },
];

describe('buildCatchUpPrompt', () => {
  it('lists each point with its cap and asks for one rewritten line per id', () => {
    const prompt = buildCatchUpPrompt(points, 30);
    expect(prompt).toContain('p3 | max 8 words | We cut the steps from fourteen to five.');
    expect(prompt).toContain('p4 | max 7 words | The support team wrote down every step.');
    expect(prompt).toContain('Reply with one rewritten line per id, each within its cap:');
    expect(prompt).toContain('p3| shortened sentence');
    expect(prompt).toContain("Keep the speaker's own words where possible.");
    expect(prompt).toContain('Keep every number and name from the original point.');
    expect(prompt).toContain('Never add facts, names or numbers.');
    expect(prompt).toContain('Each line must be at or under its stated word cap.');
    expect(prompt).toContain('Never drop a must-say point.');
    expect(prompt).not.toContain('Word budget:');
    expect(prompt).not.toContain('drop| p5');
  });
});

describe('parseCatchUpReply', () => {
  it('parses shortened lines and drop lines', () => {
    const reply = ['p3| We cut steps from fourteen to five.', 'drop| p4', 'drop| p5, p6'].join('\n');
    expect(parseCatchUpReply(reply)).toEqual({
      lines: [{ id: 'p3', text: 'We cut steps from fourteen to five.' }],
      drops: ['p4', 'p5', 'p6'],
    });
  });

  it('ignores blank lines, code fences and prose', () => {
    const fence = String.fromCharCode(96).repeat(3);
    const reply = [fence, 'Here you go:', '', 'p3 | Short line.', fence].join('\n');
    expect(parseCatchUpReply(reply)).toEqual({ lines: [{ id: 'p3', text: 'Short line.' }], drops: [] });
  });
});

describe('requestCatchUpCandidate', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetReasoningPreference();
  });

  it('posts the prompt and returns the parsed candidate with metrics', async () => {
    let sent = '';
    let body: Record<string, unknown> = {};
    const fake = (async (_url: string, init?: RequestInit) => {
      sent = String(init?.body ?? '');
      body = JSON.parse(sent);
      return new Response(JSON.stringify({
        text: 'p3| We cut steps from fourteen to five.\ndrop| p4',
        model: 'test-model', ttftMs: 12, totalMs: 30, outputTokens: 15,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fake);
    const reply = await requestCatchUpCandidate({ points, budget: 20 });
    expect(sent).toContain('p3 | max 8 words | We cut the steps from fourteen to five.');
    expect(reply.candidate.lines).toEqual([{ id: 'p3', text: 'We cut steps from fourteen to five.' }]);
    expect(reply.candidate.drops).toEqual(['p4']);
    expect(reply.model).toBe('test-model');
    expect(reply.outputTokens).toBe(15);
    expect(body).toMatchObject({ reasoning_effort: 'none', max_tokens: 60 * points.length + 100 });
  });
});

describe('tokensPerSecond', () => {
  it('computes output tokens per second and handles zero time', () => {
    expect(tokensPerSecond(20, 1000)).toBe(20);
    expect(tokensPerSecond(15, 500)).toBe(30);
    expect(tokensPerSecond(10, 0)).toBe(0);
  });
});
describe('buildCatchUpPrompt minimum mode', () => {
  it('uses the same per-line cap format for a small budget', () => {
    const prompt = buildCatchUpPrompt(points, 5);
    expect(prompt).toContain('p3 | max 5 words | We cut the steps from fourteen to five.');
    expect(prompt).not.toContain('Word budget:');
  });
});
