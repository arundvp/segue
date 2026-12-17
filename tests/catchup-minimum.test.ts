import { describe, expect, it } from 'vitest';
import { createLedger } from '../src/ledger';
import { verifyCatchUp, type CatchUpCandidate, type CatchUpPoint } from '../src/verifier';

const cand = (lines: Array<[string, string]>): CatchUpCandidate => ({
  lines: lines.map(([id, text]) => ({ id, text })),
  drops: [],
});

const ledger = (points: CatchUpPoint[]) =>
  createLedger(points.map(({ id, text, must }) => ({ id, text, must })), 60);

describe('verifyCatchUp with a very small budget', () => {
  it('uses the per-line cap with the 60% floor', () => {
    const points: CatchUpPoint[] = [
      {
        id: 'p1',
        text: 'We cut the steps from fourteen to five and the time from nine days to two without removing a security check.',
        must: true,
        words: 21,
      },
    ];
    const candidate = cand([['p1', 'We cut steps 14 5 9 2 days time without.']]);
    expect(verifyCatchUp(candidate, ledger(points), points, 5)).toBe('pass');
  });

  it('fails a line longer than its cap', () => {
    const points: CatchUpPoint[] = [
      {
        id: 'p1',
        text: 'We cut the steps from fourteen to five and the time from nine days to two without removing a security check.',
        must: true,
        words: 21,
      },
    ];
    const candidate = cand([['p1', points[0].text]]);
    expect(verifyCatchUp(candidate, ledger(points), points, 5)).toBe('budget');
  });

  it('never allows fewer words than needed to keep every number', () => {
    const points: CatchUpPoint[] = [{ id: 'p1', text: '14 5 nine', must: true, words: 3 }];
    const candidate = cand([['p1', '14 5']]);
    expect(verifyCatchUp(candidate, ledger(points), points, 5)).toBe('numbers');
  });
});
