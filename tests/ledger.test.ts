import { describe, expect, it } from 'vitest';
import {
  advanceClock,
  createLedger,
  cutTarget,
  markDropped,
  markSaid,
  markSpoken,
  pendingPoints,
  setFrozenLines,
  setPace,
  setState,
  wordBudget,
  type PointInput,
} from '../src/ledger';

const input: PointInput[] = [
  { id: 'p1', text: 'Open with the number', must: true },
  { id: 'p2', text: 'The detour story', must: false },
  { id: 'p3', text: 'What we cut', must: true },
  { id: 'p4', text: 'The ask', must: false },
];

const fresh = () => createLedger(input, 600);

describe('createLedger', () => {
  it('starts with pending points, 150 wpm, a zero clock and ON_SCRIPT', () => {
    const ledger = fresh();
    expect(ledger.points.map((p) => p.status)).toEqual([
      'pending',
      'pending',
      'pending',
      'pending',
    ]);
    expect(ledger.points.map((p) => p.id)).toEqual(['p1', 'p2', 'p3', 'p4']);
    expect(ledger.paceWpm).toBe(150);
    expect(ledger.elapsedSec).toBe(0);
    expect(ledger.targetSec).toBe(600);
    expect(ledger.state).toBe('ON_SCRIPT');
    expect(ledger.frozenLines).toEqual([]);
    expect(ledger.spoken).toEqual([]);
  });

  it('does not mutate its input', () => {
    const copy = structuredClone(input);
    createLedger(input, 600);
    expect(input).toEqual(copy);
  });
});

describe('advanceClock', () => {
  it('adds seconds and returns a new ledger', () => {
    const before = fresh();
    const after = advanceClock(before, 90);
    expect(after.elapsedSec).toBe(90);
    expect(before.elapsedSec).toBe(0);
    expect(after).not.toBe(before);
  });
});

describe('cutTarget', () => {
  it('never cuts below thirty seconds remaining', () => {
    const ledger = advanceClock(fresh(), 550);
    expect(cutTarget(ledger, 60).targetSec).toBe(580);
    expect(cutTarget(advanceClock(fresh(), 580), 60).targetSec).toBe(600);
    expect(cutTarget(fresh(), 60).targetSec).toBe(540);
  });
});

describe('wordBudget', () => {
  it('is pace times minutes left, minus words in the frozen lines', () => {
    const ledger = setFrozenLines(fresh(), ['a b c']);
    expect(wordBudget(ledger)).toBe(1497);
  });

  it('uses the measured pace once it is set', () => {
    const ledger = setPace(setFrozenLines(fresh(), ['a b c']), 120);
    expect(wordBudget(ledger)).toBe(1197);
  });

  it('shrinks as the clock runs', () => {
    expect(wordBudget(advanceClock(fresh(), 300))).toBe(750);
  });

  it('is zero once the target time is used up', () => {
    expect(wordBudget(advanceClock(fresh(), 660))).toBe(0);
  });
});

describe('markSpoken', () => {
  it('keeps only the last three spoken sentences', () => {
    let ledger = fresh();
    for (const sentence of ['one', 'two', 'three', 'four']) {
      ledger = markSpoken(ledger, sentence);
    }
    expect(ledger.spoken).toEqual(['two', 'three', 'four']);
  });
});

describe('point status', () => {
  it('markSaid flips exactly one point to said', () => {
    const ledger = markSaid(fresh(), 'p2');
    expect(ledger.points.map((p) => p.status)).toEqual([
      'pending',
      'said',
      'pending',
      'pending',
    ]);
    expect(fresh().points[1].status).toBe('pending');
  });

  it('markSaid rejects an unknown id', () => {
    expect(() => markSaid(fresh(), 'p9')).toThrow(/p9/);
  });

  it('markDropped flips exactly one point to dropped', () => {
    const ledger = markDropped(fresh(), 'p4');
    expect(ledger.points.map((p) => p.status)).toEqual([
      'pending',
      'pending',
      'pending',
      'dropped',
    ]);
  });

  it('pendingPoints leaves out said and dropped points', () => {
    const ledger = markDropped(markSaid(fresh(), 'p1'), 'p4');
    expect(pendingPoints(ledger).map((p) => p.id)).toEqual(['p2', 'p3']);
  });
});

describe('state, pace and frozen lines', () => {
  it('setState replaces the state', () => {
    expect(setState(fresh(), 'OFF_SCRIPT').state).toBe('OFF_SCRIPT');
    expect(setState(fresh(), 'SKIPPED').state).toBe('SKIPPED');
  });

  it('setPace replaces the default pace', () => {
    expect(setPace(fresh(), 132).paceWpm).toBe(132);
  });

  it('setFrozenLines replaces the frozen lines', () => {
    const ledger = setFrozenLines(fresh(), ['first', 'second']);
    expect(ledger.frozenLines).toEqual(['first', 'second']);
  });
});
