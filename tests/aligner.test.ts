import { describe, expect, it } from 'vitest';
import { createLedger, markSaid, type PointInput } from '../src/ledger';
import {
  alignWord,
  buildScript,
  initialAlignState,
  UNMATCHED_LIMIT,
  WINDOW,
  type AlignState,
  type ScriptWord,
} from '../src/aligner';

const input: PointInput[] = [
  { id: 'p1', text: 'alpha beta', must: true },
  { id: 'p2', text: 'gamma delta', must: false },
  { id: 'p3', text: 'epsilon zeta', must: true },
  { id: 'p4', text: 'eta theta', must: false },
];

const script = (): ScriptWord[] => buildScript(createLedger(input, 600).points);

function speak(state: AlignState, words: string[], s: ScriptWord[]) {
  let current = state;
  let last: ReturnType<typeof alignWord> | undefined;
  for (const word of words) {
    last = alignWord(current, word, s);
    current = last.state;
  }
  return { state: current, last: last! };
}

describe('buildScript', () => {
  it('flattens pending points in order and tags every word with its point id', () => {
    expect(script().map((w) => w.word)).toEqual([
      'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta',
    ]);
    expect(script().map((w) => w.pointId)).toEqual([
      'p1', 'p1', 'p2', 'p2', 'p3', 'p3', 'p4', 'p4',
    ]);
  });

  it('leaves out said and dropped points', () => {
    const ledger = markSaid(createLedger(input, 600), 'p1');
    expect(buildScript(ledger.points).map((w) => w.word)).toEqual([
      'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta',
    ]);
  });

  it('splits on whitespace and punctuation', () => {
    const messy = createLedger(
      [{ id: 'p1', text: 'Open, with the number.', must: true }],
      600,
    );
    expect(buildScript(messy.points).map((w) => w.word)).toEqual([
      'Open,', 'with', 'the', 'number.',
    ]);
  });
});

describe('on-script matching', () => {
  it('advances one position per matched word', () => {
    const { state, last } = speak(initialAlignState(), ['alpha'], script());
    expect(last.event).toBe('ON_SCRIPT');
    expect(state.position).toBe(1);
  });

  it('ignores case and punctuation', () => {
    const messy = buildScript(
      createLedger([{ id: 'p1', text: 'Open, with the number.', must: true }], 600).points,
    );
    const { state, last } = speak(initialAlignState(), ['OPEN', 'with', 'NUMBER'], messy);
    expect(last.event).toBe('ON_SCRIPT');
    expect(state.position).toBe(4);
  });

  it('matches inside the next 40 words', () => {
    const far = createLedger(
      [{ id: 'p1', text: Array.from({ length: 60 }, (_, i) => 'w' + i).join(' '), must: true }],
      600,
    );
    const s = buildScript(far.points);
    const { last } = speak(initialAlignState(), ['w' + (WINDOW - 1)], s);
    expect(last.event).toBe('ON_SCRIPT');
    expect(last.state.position).toBe(WINDOW);
  });

  it('does not match beyond the window', () => {
    const far = createLedger(
      [{ id: 'p1', text: Array.from({ length: 60 }, (_, i) => 'w' + i).join(' '), must: true }],
      600,
    );
    const s = buildScript(far.points);
    const { last } = speak(initialAlignState(), ['w' + WINDOW], s);
    expect(last.state.position).toBe(0);
    expect(last.state.unmatched).toBe(1);
  });
});

describe('off-script detection', () => {
  it('reports ON_SCRIPT for the first five misses', () => {
    const s = script();
    for (let i = 1; i < UNMATCHED_LIMIT; i++) {
      const { last } = speak(initialAlignState(), ['zz' + i], s);
      expect(last.event).toBe('ON_SCRIPT');
    }
  });

  it('reports OFF_SCRIPT on the sixth miss in a row', () => {
    const s = script();
    const misses = Array.from({ length: UNMATCHED_LIMIT }, (_, i) => 'zz' + i);
    const { last } = speak(initialAlignState(), misses, s);
    expect(last.event).toBe('OFF_SCRIPT');
  });

  it('resets the run when a script word arrives', () => {
    const s = script();
    const misses = Array.from({ length: UNMATCHED_LIMIT - 1 }, (_, i) => 'zz' + i);
    const first = speak(initialAlignState(), misses, s);
    const hit = alignWord(first.state, 'alpha', s);
    expect(hit.event).toBe('ON_SCRIPT');
    expect(hit.state.unmatched).toBe(0);
    const six = Array.from({ length: UNMATCHED_LIMIT }, (_, i) => 'yy' + i);
    const again = speak(hit.state, six, s);
    expect(again.last.event).toBe('OFF_SCRIPT');
  });
});

describe('skip detection', () => {
  it('reports SKIPPED when a match lands past the current point', () => {
    const s = script();
    const { state, last } = speak(initialAlignState(), ['gamma'], s);
    expect(last.event).toBe('SKIPPED');
    if (last.event === 'SKIPPED') {
      expect(last.skipped).toEqual(['p1']);
    }
    expect(state.position).toBe(3);
  });

  it('names every point jumped over when a later point is said early', () => {
    const s = script();
    const atP2 = alignWord(alignWord(initialAlignState(), 'alpha', s).state, 'beta', s).state;
    const last = alignWord(atP2, 'eta', s);
    expect(last.event).toBe('SKIPPED');
    if (last.event === 'SKIPPED') {
      expect(last.skipped).toEqual(['p2', 'p3']);
    }
    expect(last.state.position).toBe(7);
  });

  it('does not treat a common word in a later point as a skip', () => {
    const s = buildScript(
      createLedger(
        [
          { id: 'p1', text: 'alpha beta', must: true },
          { id: 'p2', text: 'the gamma', must: false },
        ],
        600,
      ).points,
    );
    const last = alignWord(initialAlignState(), 'the', s);
    expect(last.event).toBe('ON_SCRIPT');
    expect(last.state.position).toBe(0);
    expect(last.state.unmatched).toBe(1);
  });

  it('still matches a common word inside the current point', () => {
    const s = buildScript(
      createLedger([{ id: 'p1', text: 'alpha the beta', must: true }], 600).points,
    );
    const last = alignWord(initialAlignState(), 'the', s);
    expect(last.event).toBe('ON_SCRIPT');
    expect(last.state.position).toBe(2);
  });

  it('reports the exact words skipped inside a point', () => {
    const s = buildScript(
      createLedger([{ id: 'p1', text: 'alpha beta gamma delta', must: true }], 600).points,
    );
    const first = alignWord(initialAlignState(), 'alpha', s);
    const last = alignWord(first.state, 'delta', s);
    expect(last.missed).toEqual(['beta', 'gamma']);
    expect(last.event).toBe('ON_SCRIPT');
  });

  it('stays on script for words inside the current point', () => {
    const s = script();
    const last = alignWord(initialAlignState(), 'beta', s);
    expect(last.event).toBe('ON_SCRIPT');
  });
});

describe('purity', () => {
  it('does not mutate the incoming state', () => {
    const s = script();
    const state = initialAlignState();
    const frozen = structuredClone(state);
    alignWord(state, 'alpha', s);
    expect(state).toEqual(frozen);
  });
});
