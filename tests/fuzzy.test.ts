import { describe, expect, it } from 'vitest';
import { createLedger } from '../src/ledger';
import { canonicalizeWords } from '../src/numbers';
import {
  alignWord,
  buildScript,
  editDistance,
  fuzzyMatch,
  initialAlignState,
  type AlignState,
  type ScriptWord,
} from '../src/aligner';

const one = (text: string) =>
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

describe('fuzzyMatch', () => {
  it('accepts one edit on words of five letters or fewer', () => {
    expect(fuzzyMatch('cot', 'cat')).toBe(true);
    expect(fuzzyMatch('cats', 'cuts')).toBe(true);
  });

  it('accepts two edits on longer words', () => {
    expect(fuzzyMatch('recoginzed', 'recognized')).toBe(true);
  });

  it('matches truncated words Chrome commonly returns', () => {
    expect(fuzzyMatch('lead', 'leaders')).toBe(true);
    expect(fuzzyMatch('econ', 'economy')).toBe(true);
    expect(fuzzyMatch('conf', 'conference')).toBe(true);
    expect(fuzzyMatch('four', 'fourth')).toBe(true);
    expect(fuzzyMatch('team', 'teams')).toBe(true);
  });

  it('rejects more edits than the threshold allows', () => {
    expect(fuzzyMatch('dog', 'cat')).toBe(false);
    expect(fuzzyMatch('understandable', 'understanding')).toBe(false);
  });

  it('treats number words and digits as equivalent', () => {
    expect(fuzzyMatch('14', 'fourteen')).toBe(true);
    expect(fuzzyMatch('5', 'five')).toBe(true);
    expect(fuzzyMatch('9', 'nine')).toBe(true);
    expect(fuzzyMatch('2', 'two')).toBe(true);
    expect(fuzzyMatch('0', 'zero')).toBe(true);
    expect(fuzzyMatch('100', 'hundred')).toBe(true);
    expect(fuzzyMatch('21', 'twenty-one')).toBe(true);
    expect(fuzzyMatch('14', 'fifteen')).toBe(false);
    expect(fuzzyMatch('14', '15')).toBe(false);
  });

  it('matches ordinals, percentages and decades', () => {
    expect(fuzzyMatch('1st', 'first')).toBe(true);
    expect(fuzzyMatch('21st', 'twenty-first')).toBe(true);
    expect(fuzzyMatch('20%', 'twenty percent')).toBe(true);
    expect(fuzzyMatch('90s', 'nineties')).toBe(true);
    expect(fuzzyMatch('one', 'first')).toBe(false);
  });

  it('canonicalizes multiword numbers and percentages the same way on both sides', () => {
    expect(canonicalizeWords(['twenty', 'one'])).toEqual(['n21']);
    expect(canonicalizeWords(['20%'])).toEqual(['20', 'percent']);
    expect(canonicalizeWords(['twenty', 'percent'])).toEqual(['twenty', 'percent']);
    expect(fuzzyMatch(canonicalizeWords(['20%'])[0], canonicalizeWords(['twenty', 'percent'])[0])).toBe(true);
  });

  it('ignores case and punctuation', () => {
    expect(fuzzyMatch('LLMs,', 'llms')).toBe(true);
  });

  it('computes edit distance', () => {
    expect(editDistance('lms', 'llms')).toBe(1);
    expect(editDistance('abc', 'abc')).toBe(0);
  });
});

describe('misheard transcripts', () => {
  it('matches LMS against LLMs', () => {
    const s = one('LLMs are fast');
    const { state, last } = speak(initialAlignState(), ['LMS', 'are'], s);
    expect(last.event).toBe('ON_SCRIPT');
    expect(state.position).toBe(2);
  });

  it('matches a two-edit mishearing of a long word', () => {
    const s = one('recognized the pattern');
    const { state } = speak(initialAlignState(), ['recoginzed', 'the'], s);
    expect(state.position).toBe(2);
  });

  it('keeps tracking through Chrome truncated words', () => {
    const s = one('leaders economy will wrap up summit in Miami today');
    const heard = ['lead', 'econ', 'will', 'wrap', 'up', 'summ', 'in', 'Miami', 'today'];
    const { state, last } = speak(initialAlignState(), heard, s);
    expect(last.event).toBe('ON_SCRIPT');
    expect(state.position).toBe(9);
  });

  it('keeps a misheard sentence on script', () => {
    const s = one('The model runs on one GPU and cost falls with batch size');
    const heard = ['the', 'modle', 'runs', 'on', 'won', 'GPU', 'and', 'cosst', 'falls'];
    const { state, last } = speak(initialAlignState(), heard, s);
    expect(last.event).toBe('ON_SCRIPT');
    expect(state.position).toBeGreaterThanOrEqual(8);
  });
});

