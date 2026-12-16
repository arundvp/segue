import { describe, expect, it } from 'vitest';
import { createLedger, markDropped, setPointText } from '../src/ledger';
import { chipsFor, plannedForDisplay, type SessionState } from '../src/view';
import {
  clockSummary, comingUp, listeningPill, mustSayItems, plainActivity, setupSummary,
} from '../src/ui-format';

function stateWith(overrides: Partial<SessionState> = {}): SessionState {
  const ledger = createLedger([{ id: 'p1', text: 'one two three', must: true }], 60);
  return {
    ledger,
    frozen: [],
    planned: [],
    chips: [],
    model: '',
    rewriteMs: 0,
    rewriting: false,
    error: '',
    keptReason: '',
    caughtUpMs: null,
    bridge: '',
    partial: '',
    transcript: [],
    missed: [],
    events: [],
    originals: new Map(),
    ...overrides,
  };
}

describe('setup and clock wording', () => {
  it('summarises points, must-say lines and approximate word count', () => {
    const words = Array.from({ length: 21 }, () => 'word').join(' ');
    const points = Array.from({ length: 5 }, (_, index) => ({
      id: 'p' + (index + 1), text: words, must: index === 0 || index === 3,
    }));
    expect(setupSummary(points)).toBe('5 points · 2 must-say · about 105 words');
  });

  it('describes the clock against the projected finish', () => {
    const ledger = { ...createLedger([{ id: 'p1', text: 'word '.repeat(75).trim(), must: true }], 60), elapsedSec: 20, paceWpm: 150 };
    expect(clockSummary(stateWith({ ledger }))).toBe('of 1:00 · on pace to finish 10 s early');
  });

  it('turns microphone state into a plain-language pill', () => {
    const ledger = { ...createLedger([{ id: 'p1', text: 'hello', must: true }], 60), paceWpm: 112 };
    const state = stateWith({ ledger });
    expect(listeningPill(state, '', false)).toBe('Listening · 112 words a minute');
    expect(listeningPill(state, 'restarting (session ended)', false)).toBe('Reconnecting microphone · 112 words a minute');
    expect(listeningPill(state, 'mic error: not-allowed', false)).toBe('Microphone error · 112 words a minute');
    expect(listeningPill(state, '', true)).toBe('Stopped · 112 words a minute');
  });
});

describe('live zones', () => {
  it('keeps shortened and dropped points in the coming-up list', () => {
    const points = [
      { id: 'p1', text: 'first point', must: true },
      { id: 'p2', text: 'second point', must: false },
      { id: 'p3', text: 'short third', must: false },
      { id: 'p4', text: 'fourth point', must: true },
      { id: 'p5', text: 'fifth point', must: false },
    ];
    let ledger = createLedger(points, 180);
    ledger = setPointText(ledger, 'p3', 'short third');
    ledger = markDropped(ledger, 'p5');
    const order = ['p1', 'p4', 'p2', 'p3'];
    const state = stateWith({
      ledger,
      frozen: ['first point', 'fourth point'],
      planned: plannedForDisplay(order, ledger, new Set(['p3'])),
      chips: chipsFor(ledger, order),
      originals: new Map([['p3', 'this was the original third point']]),
    });
    const items = comingUp(state);
    expect(items.map((item) => item.id)).toEqual(['p2', 'p3', 'p5']);
    expect(items[1]).toMatchObject({ kind: 'shortened', originalWords: 6, currentWords: 2 });
    expect(items[2]).toMatchObject({ kind: 'dropped', text: 'fifth point' });
  });

  it('labels must-say states with plain words', () => {
    const ledger = createLedger([
      { id: 'p1', text: 'first', must: true },
      { id: 'p2', text: 'second', must: true },
      { id: 'p3', text: 'third', must: true },
    ], 60);
    const state = stateWith({
      ledger: { ...ledger, points: ledger.points.map((point, index) => ({ ...point, status: index === 0 ? 'said' : 'pending' })) },
      chips: [
        { id: 'p1', text: 'first', state: 'said' },
        { id: 'p2', text: 'second', state: 'scheduled' },
        { id: 'p3', text: 'third', state: 'at risk' },
      ],
    });
    expect(mustSayItems(state, new Map([['p1', 24]])).map((item) => item.label)).toEqual([
      'Said at 0:24', 'Scheduled · time reserved', 'At risk',
    ]);
  });

  it('translates raw activity into plain language', () => {
    const state = stateWith({ rewriteMs: 2034 });
    expect(plainActivity('point said p1: hello', state)).toBe('Point 1 said');
    expect(plainActivity('bridge shown: a bridge', state)).toBe('Bridge written · 2,034 ms');
    expect(plainActivity('catch-up applied (normal, 1 lines shortened, 500 ms, m); shortened: p3="x"; dropped: p4, p5', state))
      .toBe('Caught up: 1 line shortened, 2 dropped');
    expect(plainActivity("catch-up kept original (negation: p4 lost 'not')", state))
      .toBe("Rewrite rejected: it lost the word 'not'");
  });
});
