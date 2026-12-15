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
  { id: 'p4', text: 'omega sigma', must: false },
];

const script = (): ScriptWord[] => buildScript(createLedger(input, 600).points);

const one = (text: string): ScriptWord[] =>
  buildScript(createLedger([{ id: 'p1', text, must: true }], 600).points);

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
      'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'omega', 'sigma',
    ]);
    expect(script().map((w) => w.pointId)).toEqual([
      'p1', 'p1', 'p2', 'p2', 'p3', 'p3', 'p4', 'p4',
    ]);
  });

  it('leaves out said and dropped points', () => {
    const ledger = markSaid(createLedger(input, 600), 'p1');
    expect(buildScript(ledger.points).map((w) => w.word)).toEqual([
      'gamma', 'delta', 'epsilon', 'zeta', 'omega', 'sigma',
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
  it('does not advance on a single match; two of three advance', () => {
    const s = script();
    const first = alignWord(initialAlignState(), 'alpha', s);
    expect(first.event).toBe('ON_SCRIPT');
    expect(first.state.position).toBe(0);
    const second = alignWord(first.state, 'beta', s);
    expect(second.state.position).toBe(2);
  });

  it('advances even when the middle word of three is a miss', () => {
    const s = script();
    const { state } = speak(initialAlignState(), ['alpha', 'zz', 'beta'], s);
    expect(state.position).toBe(2);
  });

  it('ignores case and punctuation', () => {
    const messy = one('Open, with the number.');
    const { state, last } = speak(initialAlignState(), ['OPEN', 'with', 'the', 'NUMBER'], messy);
    expect(last.event).toBe('ON_SCRIPT');
    expect(state.position).toBe(4);
  });

  it('matches inside the next 40 words', () => {
    const words = Array.from({ length: 40 }, () => 'filler');
    words[WINDOW - 2] = 'alphabetical';
    words[WINDOW - 1] = 'consonant';
    const s = one(words.join(' '));
    const { last } = speak(initialAlignState(), ['alphabetical', 'consonant'], s);
    expect(last.event).toBe('ON_SCRIPT');
    expect(last.state.position).toBe(WINDOW);
  });

  it('does not match beyond the window', () => {
    const words = Array.from({ length: 41 }, () => 'filler');
    words[WINDOW] = 'boundaryword';
    const s = one(words.join(' '));
    const { last } = speak(initialAlignState(), ['boundaryword'], s);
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
  it('reports SKIPPED when two matches land past the current point', () => {
    const s = script();
    const { state, last } = speak(initialAlignState(), ['gamma', 'delta'], s);
    expect(last.event).toBe('SKIPPED');
    expect(last.skipped).toEqual(['p1']);
    expect(state.position).toBe(4);
  });

  it('does not skip on a single far match alone', () => {
    const s = script();
    const last = alignWord(initialAlignState(), 'gamma', s);
    expect(last.event).toBe('ON_SCRIPT');
    expect(last.state.position).toBe(0);
    expect(last.skipped).toEqual([]);
  });

  it('names every point jumped over when a later point is said early', () => {
    const s = script();
    const atP2 = speak(initialAlignState(), ['alpha', 'beta'], s).state;
    const first = alignWord(atP2, 'omega', s);
    expect(first.event).toBe('ON_SCRIPT');
    expect(first.state.position).toBe(2);
    const last = alignWord(first.state, 'sigma', s);
    expect(last.event).toBe('SKIPPED');
    expect(last.skipped).toEqual(['p2', 'p3']);
    expect(last.state.position).toBe(8);
  });

  it('does not skip on scattered matches from a stray word', () => {
    const s = buildScript(
      createLedger(
        [
          { id: 'p1', text: 'Last quarter we cut onboarding from nine days to two', must: true },
          { id: 'p2', text: 'Then we found three forms that asked the same question twice', must: false },
        ],
        600,
      ).points,
    );
    const { state, last } = speak(initialAlignState(), ['Last', 'quarter', 'forms'], s);
    expect(last.event).toBe('ON_SCRIPT');
    expect(state.position).toBe(2);
    expect(last.skipped).toEqual([]);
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
    const s = one('alpha the beta');
    const { state } = speak(initialAlignState(), ['alpha', 'the'], s);
    expect(state.position).toBe(2);
  });

  it('reports the exact words skipped inside a point', () => {
    const s = one('alpha beta gamma delta');
    const { last } = speak(initialAlignState(), ['alpha', 'gamma', 'delta'], s);
    expect(last.missed).toEqual(['beta']);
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
