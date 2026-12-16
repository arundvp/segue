import { describe, expect, it } from 'vitest';
import { createLedger } from '../src/ledger';
import { verifyCatchUp, type CatchUpCandidate, type CatchUpPoint } from '../src/verifier';

const cand = (lines: Array<[string, string]>): CatchUpCandidate => ({
  lines: lines.map(([id, text]) => ({ id, text })),
  drops: [],
});

const ledger = (points: CatchUpPoint[]) =>
  createLedger(points.map(({ id, text, must }) => ({ id, text, must })), 60);

describe('verifyCatchUp minimum mode (budget under 10)', () => {
  it('replaces the budget check with a 12-word per-line limit', () => {
    const points: CatchUpPoint[] = [
      { id: 'p1', text: 'We cut the steps from fourteen to five.', must: true, words: 8 },
    ];
    const candidate = cand([['p1', 'We cut steps from fourteen to five.']]);
    expect(verifyCatchUp(candidate, ledger(points), points, 5)).toBe('pass');
  });

  it('fails a line over 12 words', () => {
    const words = Array.from({ length: 15 }, (_, index) => 'word' + index);
    const points: CatchUpPoint[] = [{ id: 'p1', text: words.join(' '), must: true, words: 15 }];
    const candidate = cand([['p1', words.slice(0, 13).join(' ')]]);
    expect(verifyCatchUp(candidate, ledger(points), points, 5)).toBe('line-limit');
  });
});