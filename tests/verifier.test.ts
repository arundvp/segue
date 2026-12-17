import { describe, expect, it } from 'vitest';
import { createLedger, markSaid, type PointInput } from '../src/ledger';
import {
  checkBridge,
  checkBudget,
  checkDrop,
  checkDuplicates,
  checkMustSay,
  checkSaidIds,
  verifySchedule,
  type Schedule,
} from '../src/verifier';

const input: PointInput[] = [
  { id: 'p1', text: 'Open with the number', must: true },
  { id: 'p2', text: 'The detour story', must: false },
  { id: 'p3', text: 'What we cut', must: true },
  { id: 'p4', text: 'The ask', must: false },
];
const ledger = () => createLedger(input, 40);
const schedule = (order: string[], drops: string[] = []): Schedule => ({ order, drops });

describe('checkBudget', () => {
  it('passes while the planned words fit the budget', () => {
    expect(checkBudget(schedule(['p1', 'p3', 'p2', 'p4']), ledger())).toBe('pass');
  });

  it('fails when planned words exceed the budget', () => {
    expect(checkBudget(schedule(['p1', 'p3', 'p2', 'p4']), createLedger(input, 4))).toBe('budget');
  });
});

describe('checkMustSay', () => {
  it('passes when every must-say point is planned', () => {
    expect(checkMustSay(schedule(['p1', 'p3']), ledger())).toBe('pass');
  });

  it('fails when a must-say point is missing', () => {
    expect(checkMustSay(schedule(['p1']), ledger())).toBe('must-say');
  });

  it('fails when a must-say point is dropped', () => {
    expect(checkMustSay(schedule(['p3'], ['p1']), ledger())).toBe('must-say');
  });
});

describe('checkSaidIds', () => {
  it('fails when a said point is scheduled again', () => {
    expect(checkSaidIds(schedule(['p2']), markSaid(ledger(), 'p2'))).toBe('already-said');
  });

  it('fails when a said point is dropped', () => {
    expect(checkSaidIds(schedule(['p1'], ['p2']), markSaid(ledger(), 'p2'))).toBe('already-said');
  });

  it('passes for pending ids', () => {
    expect(checkSaidIds(schedule(['p1', 'p2']), ledger())).toBe('pass');
  });
});

describe('checkDuplicates', () => {
  it('fails when an id appears twice', () => {
    expect(checkDuplicates(schedule(['p1', 'p1']), ledger())).toBe('duplicate');
  });

  it('fails when an id is both planned and dropped', () => {
    expect(checkDuplicates(schedule(['p1'], ['p1']), ledger())).toBe('duplicate');
  });

  it('fails for an unknown id', () => {
    expect(checkDuplicates(schedule(['p9']), ledger())).toBe('duplicate');
  });
});

describe('checkDrop', () => {
  it('passes for an optional point', () => {
    expect(checkDrop(schedule(['p1'], ['p2']), ledger())).toBe('pass');
  });

  it('fails for a must-say point', () => {
    expect(checkDrop(schedule(['p3'], ['p1']), ledger())).toBe('drop');
  });
});

describe('verifySchedule', () => {
  it('passes a full schedule', () => {
    expect(verifySchedule(schedule(['p1', 'p3', 'p2']), ledger())).toEqual({ ok: true });
  });

  it('names the first failing check', () => {
    expect(verifySchedule(schedule(['p1'], ['p2']), createLedger(input, 0))).toEqual({
      ok: false,
      failed: 'budget',
    });
  });
});

describe('checkBridge', () => {
  it('passes a short sentence built from script words', () => {
    expect(checkBridge('So that detour brings us back to the ask.', ledger(), [])).toBe('pass');
  });

  it('fails a sentence longer than 22 words', () => {
    expect(checkBridge(Array(23).fill('word').join(' '), ledger(), [])).toBe('too long');
  });

  it('fails a number that is not in the script or the speech', () => {
    expect(checkBridge('We shipped it in 2024.', ledger(), [])).toBe('new number');
  });

  it('fails a bridge with a trailing dash', () => {
    expect(checkBridge('So the detour brings us back to the ask and—', ledger(), [])).toBe('ends with a dash');
  });

  it('fails a name that is not in the script or the speech', () => {
    expect(checkBridge('That is exactly what Priya warned us about.', ledger(), [])).toBe('new name');
  });

  it('allows a name that is in the script', () => {
    const named = createLedger([{ id: 'p1', text: 'Arun built the prototype', must: true }], 40);
    expect(checkBridge('Arun built the prototype for us.', named, [])).toBe('pass');
  });

  it('fails a bridge that repeats the next point', () => {
    expect(checkBridge('So the detour brings us to what we cut.', ledger(), [], 'What we cut'))
      .toBe('repeats the next point');
  });
});
