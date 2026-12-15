import { describe, expect, it } from 'vitest';
import { createLedger, markSaid, setState, type PointInput } from '../src/ledger';
import {
  checkBridge,
  checkDrop,
  checkMustSay,
  checkSaidIds,
  checkSentenceShape,
  checkWordBudget,
  verifyPlan,
  type PlanLine,
} from '../src/verifier';

const input: PointInput[] = [
  { id: 'p1', text: 'Open with the number', must: true },
  { id: 'p2', text: 'The detour story', must: false },
  { id: 'p3', text: 'What we cut', must: true },
  { id: 'p4', text: 'The ask', must: false },
];

// 150 wpm over 40 seconds is a 100-word budget.
const ledger = () => createLedger(input, 40);
const words = (n: number) => Array(n).fill('word').join(' ');

const point = (id: string, n: number): PlanLine => ({
  kind: 'point',
  id,
  text: words(n),
});
const bridge = (n = 3): PlanLine => ({ kind: 'bridge', text: words(n) });
const drop = (id: string): PlanLine => ({ kind: 'drop', id });

describe('check 1: word budget', () => {
  it('passes inside 85 to 105 percent of the budget', () => {
    expect(checkWordBudget([point('p1', 50), point('p3', 50)], ledger())).toBe('pass');
    expect(checkWordBudget([point('p1', 85)], ledger())).toBe('pass');
    expect(checkWordBudget([point('p1', 105)], ledger())).toBe('pass');
  });

  it('fails outside the band', () => {
    expect(checkWordBudget([point('p1', 84)], ledger())).toBe('word-budget');
    expect(checkWordBudget([point('p1', 106)], ledger())).toBe('word-budget');
  });

  it('counts bridge and point lines together, not drop ids', () => {
    const lines = [bridge(10), point('p1', 40), point('p3', 40), drop('p4')];
    expect(checkWordBudget(lines, ledger())).toBe('pass');
  });

  it('demands an empty plan when the budget is zero', () => {
    const spent = createLedger(input, 0);
    expect(checkWordBudget([], spent)).toBe('pass');
    expect(checkWordBudget([bridge()], spent)).toBe('word-budget');
  });
});

describe('check 2: every pending must-say point exactly once', () => {
  it('passes when each must-say point appears once', () => {
    expect(checkMustSay([point('p1', 10), point('p3', 10)], ledger())).toBe('pass');
  });

  it('fails when a must-say point is missing', () => {
    expect(checkMustSay([point('p1', 10)], ledger())).toBe('must-say');
  });

  it('fails when a must-say point appears twice', () => {
    const lines = [point('p1', 10), point('p3', 10), point('p3', 10)];
    expect(checkMustSay(lines, ledger())).toBe('must-say');
  });
});

describe('check 3: no already-said point id', () => {
  it('fails when a point line reuses a said id', () => {
    const said = markSaid(ledger(), 'p2');
    expect(checkSaidIds([point('p2', 10)], said)).toBe('already-said');
  });

  it('fails when a drop line reuses a said id', () => {
    const said = markSaid(ledger(), 'p2');
    expect(checkSaidIds([drop('p2')], said)).toBe('already-said');
  });

  it('passes for pending ids', () => {
    expect(checkSaidIds([point('p4', 10)], ledger())).toBe('pass');
  });
});

describe('check 4: bridge placement', () => {
  const offScript = () => setState(ledger(), 'OFF_SCRIPT');

  it('requires a leading bridge when off script', () => {
    expect(checkBridge([point('p1', 10)], offScript())).toBe('bridge');
  });

  it('fails when the bridge is not first', () => {
    expect(checkBridge([point('p1', 10), bridge()], offScript())).toBe('bridge');
  });

  it('passes with a leading bridge', () => {
    expect(checkBridge([bridge(), point('p1', 10)], offScript())).toBe('pass');
  });

  it('forbids any bridge when on script', () => {
    expect(checkBridge([bridge(), point('p1', 10)], ledger())).toBe('bridge');
    expect(checkBridge([point('p1', 10)], ledger())).toBe('pass');
  });
});

describe('check 5: sentence shape', () => {
  it('allows 22 words and rejects 23', () => {
    expect(checkSentenceShape([point('p1', 22)])).toBe('pass');
    expect(checkSentenceShape([point('p1', 23)])).toBe('sentence');
  });

  it('rejects markup', () => {
    expect(checkSentenceShape([{ kind: 'bridge', text: '*so* that is why' }])).toBe('sentence');
    expect(checkSentenceShape([{ kind: 'point', id: 'p1', text: '# heading' }])).toBe('sentence');
  });

  it('rejects stage directions', () => {
    expect(checkSentenceShape([{ kind: 'point', id: 'p1', text: 'Pause (smile) here' }])).toBe('sentence');
  });
});

describe('check 6: drop only optional points', () => {
  it('passes for an optional pending point', () => {
    expect(checkDrop([drop('p2')], ledger())).toBe('pass');
  });

  it('fails for a must-say point', () => {
    expect(checkDrop([drop('p1')], ledger())).toBe('drop');
  });

  it('fails for an unknown id', () => {
    expect(checkDrop([drop('p9')], ledger())).toBe('drop');
  });
});

describe('verifyPlan', () => {
  it('reports pass when every check passes', () => {
    const lines = [
      point('p1', 20),
      point('p3', 20),
      point('p2', 20),
      point('p2', 20),
      point('p4', 20),
    ];
    expect(verifyPlan(lines, ledger())).toEqual({ ok: true });
  });

  it('names the first failing check', () => {
    expect(verifyPlan([point('p2', 50), point('p4', 50)], ledger())).toEqual({
      ok: false,
      failed: 'must-say',
    });
  });

  it('checks the budget before anything else', () => {
    expect(verifyPlan([point('p1', 5)], ledger())).toEqual({
      ok: false,
      failed: 'word-budget',
    });
  });
});
