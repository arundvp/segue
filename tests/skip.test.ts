import { describe, expect, it } from 'vitest';
import { createLedger, type PointInput } from '../src/ledger';
import {
  alignWord,
  buildScript,
  initialAlignState,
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

  it('never advances when both confirming words are common', () => {
    const s = one('Last quarter our onboarding took nine days, and every team knew that was too slow.');
    const { state } = speak(initialAlignState(), ['that', 'was'], s);
    expect(state.position).toBe(0);
  });

  it('does not treat a common word in a later point as a skip or an unmatched miss', () => {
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
    expect(last.state.unmatched).toBe(0);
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

