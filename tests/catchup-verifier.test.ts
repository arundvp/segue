import { describe, expect, it } from 'vitest';
import { createLedger, markSaid } from '../src/ledger';
import { catchUpLineCap, inspectCatchUp, numbersMatch, numbersMatchDetail, selectCatchUp, verifyCatchUp, type CatchUpCandidate, type CatchUpPoint } from '../src/verifier';

const base: CatchUpPoint[] = [
  { id: 'p1', text: 'We cut the steps from fourteen to five for the team today.', must: true, words: 12 },
  { id: 'p2', text: 'The support team wrote down every step a new customer had to take.', must: false, words: 13 },
];

const ledger = (points: CatchUpPoint[] = base) => createLedger(points.map(({ id, text, must }) => ({ id, text, must })), 60);

const cand = (lines: Array<[string, string]>, drops: string[] = []): CatchUpCandidate => ({
  lines: lines.map(([id, text]) => ({ id, text })),
  drops,
});

const good = cand([
  ['p1', 'We cut the steps from fourteen to five for the team.'],
  ['p2', 'Support team wrote down every step a new customer.'],
]);

describe('verifyCatchUp structure (a)', () => {
  it('passes a candidate with every must-say point and optional drops', () => {
    expect(verifyCatchUp(good, ledger(), base, 30)).toBe('pass');
    const dropped = cand([['p1', 'We cut the steps from fourteen to five.']], ['p2']);
    expect(verifyCatchUp(dropped, ledger(), base, 15)).toBe('pass');
  });

  it('fails a missing must-say point', () => {
    const candidate = cand([['p2', 'Support team wrote down every step a new customer.']]);
    expect(verifyCatchUp(candidate, ledger(), base, 30)).toBe('must-say');
  });

  it('fails a dropped must-say point', () => {
    const candidate = cand([['p2', 'Support team wrote down every step a new customer.']], ['p1']);
    expect(verifyCatchUp(candidate, ledger(), base, 30)).toBe('drop');
  });

  it('fails unknown, said and duplicate ids', () => {
    const unknown = cand([['p1', 'We cut the steps from fourteen to five for the team.'], ['p9', 'extra words here for the line']]);
    expect(verifyCatchUp(unknown, ledger(), base, 30)).toBe('unknown');
    const said = cand([['p1', 'We cut the steps from fourteen to five for the team.'], ['p2', 'Support team wrote down every step a new customer.']]);
    expect(verifyCatchUp(said, markSaid(ledger(), 'p2'), base, 30)).toBe('already-said');
    const duplicate = cand([['p1', 'We cut the steps from fourteen to five for the team.'], ['p1', 'We cut the steps from fourteen to five.']]);
    expect(verifyCatchUp(duplicate, ledger(), base, 30)).toBe('duplicate');
  });
});

describe('verifyCatchUp per-line cap (b)', () => {
  it('passes when every line is at or under its cap', () => {
    expect(verifyCatchUp(good, ledger(), base, 30)).toBe('pass');
    expect(verifyCatchUp(good, ledger(), base, 40)).toBe('pass');
  });

  it('fails a line over its cap with the point, count and cap', () => {
    expect(verifyCatchUp(good, ledger(), base, 15)).toBe('budget');
    const failure = inspectCatchUp(good, ledger(), base, 15);
    expect(failure?.message).toBe('budget: p1 has 11 words, cap is 8');
  });

  it('computes the cap from the budget share with a 60% and number floor', () => {
    expect(catchUpLineCap('alpha bravo charlie delta echo foxtrot golf hotel india juliet', 10, 5, 20)).toBe(6);
    expect(catchUpLineCap('14 5 nine', 3, 1, 20)).toBe(3);
    expect(catchUpLineCap('one two three four five', 5, 20, 10)).toBe(5);
    const words = Array.from({ length: 24 }, (_, index) => 'word' + index).join(' ');
    const points: CatchUpPoint[] = [{ id: 'p3', text: words, must: true, words: 24, cap: 18 }];
    const failure = inspectCatchUp(cand([['p3', words]]), ledger(points), points, 20);
    expect(failure?.message).toBe('budget: p3 has 24 words, cap is 18');
  });
});

describe('verifyCatchUp line length (c)', () => {
  it('passes a line no longer than its original', () => {
    expect(verifyCatchUp(good, ledger(), base, 30)).toBe('pass');
  });

  it('fails a line longer than its original', () => {
    const longer = cand([['p1', 'We cut the steps from fourteen to five for the team today now.']], ['p2']);
    const points: CatchUpPoint[] = [{ ...base[0], cap: 15 }];
    expect(verifyCatchUp(cand([['p1', longer.lines[0].text]]), ledger(points), points, 20)).toBe('line-length');
  });

  it('passes a 23-word line when the original is 30 words', () => {
    const words = Array.from({ length: 30 }, (_, index) => 'word' + index);
    const points: CatchUpPoint[] = [{ id: 'p1', text: words.join(' '), must: true, words: 30 }];
    const candidate = cand([['p1', words.slice(0, 23).join(' ')]]);
    expect(verifyCatchUp(candidate, ledger(points), points, 30)).toBe('pass');
  });
});

describe('verifyCatchUp numbers (d)', () => {
  it('passes equivalent numbers written differently', () => {
    expect(verifyCatchUp(good, ledger(), base, 30)).toBe('pass');
  });

  it('ignores one, first and second when written as words', () => {
    expect(numbersMatch(
      'Our first use took nine days, and every team knew that was too slow.',
      'Last quarter our onboarding took nine days, and every team knew that was far too slow.',
    )).toBe(true);
    expect(numbersMatch(
      'They found three forms asking for the same details, and no one had read two approval emails in over a year.',
      'They found three forms asking for the same details, and two approval emails nobody had read in over a year.',
    )).toBe(true);
    expect(numbersMatch('The second attempt worked', 'The attempt worked')).toBe(true);
  });

  it('still counts digits and other numbers', () => {
    expect(numbersMatch('We need 1 more', 'We need more')).toBe(false);
    expect(numbersMatch('The 1st attempt', 'The attempt')).toBe(false);
    expect(numbersMatch('The 2nd attempt', 'The attempt')).toBe(false);
  });

  it('fails a dropped number and names the offending token', () => {
    const dropped = cand([['p1', 'We cut the steps.']], ['p2']);
    expect(verifyCatchUp(dropped, ledger(), base, 5)).toBe('numbers');
    expect(numbersMatchDetail('We saved nine days', 'We saved days')).toEqual({
      ok: false, kind: 'lost', token: 'nine',
    });
  });

  it('fails a changed number', () => {
    expect(numbersMatchDetail('We cut fourteen steps', 'We cut forty steps')).toEqual({
      ok: false, kind: 'lost', token: 'fourteen',
    });
  });

  it('fails an added number', () => {
    const points: CatchUpPoint[] = [
      { id: 'p1', text: 'We cut the steps from the old flow today.', must: true, words: 9 },
    ];
    const candidate = cand([['p1', 'We cut 5']]);
    expect(verifyCatchUp(candidate, ledger(points), points, 5)).toBe('numbers');
    expect(numbersMatchDetail('We cut the steps', 'We cut the steps in 2026')).toEqual({
      ok: false, kind: 'added', token: '2026',
    });
  });

  it('reports the point id, check and offending token in the failure message', () => {
    const points: CatchUpPoint[] = [{ id: 'p3', text: 'We cut fourteen steps', must: true, words: 4 }];
    const failure = inspectCatchUp(cand([['p3', 'We cut']]), ledger(points), points, 5);
    expect(failure).toMatchObject({ check: 'numbers', pointId: 'p3', token: 'fourteen' });
    expect(failure?.message).toBe("numbers: p3 lost 'fourteen'");
  });
});

describe('verifyCatchUp names (e)', () => {
  it('passes when no new capitalized word appears after the first', () => {
    const points: CatchUpPoint[] = [{ id: 'p1', text: base[0].text, must: true, words: 12 }];
    const line = 'We cut the steps from fourteen to five for the team.';
    expect(verifyCatchUp(cand([['p1', line]]), ledger(points), points, 15)).toBe('pass');
  });

  it('fails an added name', () => {
    const points: CatchUpPoint[] = [{ id: 'p1', text: base[0].text, must: true, words: 12 }];
    const line = 'We cut the steps from fourteen to five for Priya team today.';
    expect(verifyCatchUp(cand([['p1', line]]), ledger(points), points, 15)).toBe('names');
  });
});

describe('verifyCatchUp negation (f)', () => {
  const original = 'We did not keep the old flow because the team still needed it every day.';
  const points: CatchUpPoint[] = [{ id: 'p1', text: original, must: true, words: 15 }];

  it('passes when the negation is kept', () => {
    const line = 'We did not keep the old flow because the team needed it every day.';
    expect(verifyCatchUp(cand([['p1', line]]), ledger(points), points, 20)).toBe('pass');
  });

  it('fails when the negation is removed', () => {
    const line = 'We kept the old flow because the team needed it every day.';
    expect(verifyCatchUp(cand([['p1', line]]), ledger(points), points, 20)).toBe('negation');
  });
});

describe('verifyCatchUp overlap (g)', () => {
  const points: CatchUpPoint[] = [
    { id: 'p1', text: 'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima', must: true, words: 12 },
  ];

  it('passes when at least half the non-common words come from the original', () => {
    const line = 'alpha bravo charlie delta echo foxtrot golf hotel india';
    expect(verifyCatchUp(cand([['p1', line]]), ledger(points), points, 14)).toBe('pass');
  });

  it('fails when fewer than half come from the original', () => {
    const line = 'alpha epsilon zeta eta theta iota kappa lambda mu';
    expect(verifyCatchUp(cand([['p1', line]]), ledger(points), points, 14)).toBe('coverage');
  });
});

describe('selectCatchUp', () => {
  it('picks the passing candidate closest to the budget', () => {
    const near = cand([['p1', 'We cut the steps from fourteen to five.']], ['p2']);
    const passing = cand([
      ['p1', 'We cut the steps from fourteen to five.'],
      ['p2', 'Support team wrote down every step a new customer.'],
    ]);
    const invalid = cand([['p2', 'Support team wrote down every step a new customer.']]);
    const result = selectCatchUp([near, passing, invalid], ledger(), base, 20);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.words).toBe(17);
  });

  it('reports reasons when every candidate fails', () => {
    const result = selectCatchUp([invalidCandidate()], ledger(), base, 20);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reasons).toEqual(['must-say']);
  });
});

function invalidCandidate(): CatchUpCandidate {
  return cand([['p2', 'Support team wrote down every step a new customer.']]);
}
