import { beforeEach, describe, expect, it, vi } from 'vitest';
import { startMic, type RecognitionCtor, type RecognitionLike } from '../src/sources/mic';

class FakeRecognition implements RecognitionLike {
  static instances: FakeRecognition[] = [];
  continuous = false;
  interimResults = false;
  lang = '';
  started = 0;
  stopped = 0;
  onstart: RecognitionLike['onstart'] = null;
  onresult: RecognitionLike['onresult'] = null;
  onend: RecognitionLike['onend'] = null;
  onerror: RecognitionLike['onerror'] = null;
  constructor() { FakeRecognition.instances.push(this); }
  start(): void { this.started += 1; }
  stop(): void { this.stopped += 1; this.onend?.(); }
}

const finalResult = (text: string) => Object.assign([{ transcript: text }], { isFinal: true });
const interimResult = (text: string) => Object.assign([{ transcript: text }], { isFinal: false });
const emittedWords = (onWords: ReturnType<typeof vi.fn>): string[] =>
  onWords.mock.calls.flatMap((call) => call[0] as string[]);

beforeEach(() => { FakeRecognition.instances = []; });

describe('startMic', () => {
  it('configures continuous interim recognition and starts it', () => {
    startMic({ onWords: () => {} }, FakeRecognition as RecognitionCtor);
    const r = FakeRecognition.instances[0];
    expect(r.continuous).toBe(true);
    expect(r.interimResults).toBe(true);
    expect(r.lang).toBe('en-US');
    expect(r.started).toBe(1);
  });

  it('holds back the last interim word until another word follows or it is final', () => {
    const onWords = vi.fn();
    startMic({ onWords }, FakeRecognition as RecognitionCtor);
    const r = FakeRecognition.instances[0];
    r.onresult?.({ results: [interimResult('hello')], resultIndex: 0 });
    expect(onWords).not.toHaveBeenCalled();
    r.onresult?.({ results: [interimResult('hello')], resultIndex: 0 });
    expect(onWords).not.toHaveBeenCalled();
    r.onresult?.({ results: [finalResult('hello world')], resultIndex: 0 });
    expect(emittedWords(onWords)).toEqual(['hello', 'world']);
  });

  it('emits a completed interim word once another word follows it', () => {
    const onWords = vi.fn();
    startMic({ onWords }, FakeRecognition as RecognitionCtor);
    const r = FakeRecognition.instances[0];
    r.onresult?.({ results: [interimResult('out of comp')], resultIndex: 0 });
    r.onresult?.({ results: [interimResult('out of comp')], resultIndex: 0 });
    expect(emittedWords(onWords)).toEqual(['out', 'of']);
    r.onresult?.({ results: [interimResult('out of compliance with')], resultIndex: 0 });
    expect(emittedWords(onWords)).toEqual(['out', 'of', 'compliance']);
    expect(emittedWords(onWords)).not.toContain('comp');
  });

  it('emits a word once when Chrome moves it between interim results', () => {
    const onWords = vi.fn();
    startMic({ onWords }, FakeRecognition as RecognitionCtor);
    const r = FakeRecognition.instances[0];
    r.onresult?.({ results: [interimResult('hello how'), interimResult('are you')], resultIndex: 0 });
    r.onresult?.({ results: [interimResult('hello how are'), interimResult('you')], resultIndex: 0 });
    r.onresult?.({ results: [finalResult('hello how are you')], resultIndex: 0 });
    expect(emittedWords(onWords)).toEqual(['hello', 'how', 'are', 'you']);
  });

  it('handles the exact Chrome revision sequence without emitting revised words', () => {
    const onWords = vi.fn();
    startMic({ onWords }, FakeRecognition as RecognitionCtor);
    const r = FakeRecognition.instances[0];
    for (const text of [
      'the tay',
      'the table bit',
      'the table between your',
      'the table between Europe and',
    ]) {
      r.onresult?.({ results: [interimResult(text)], resultIndex: 0 });
    }
    r.onresult?.({ results: [finalResult('The table between Europe and the US')], resultIndex: 0 });
    expect(emittedWords(onWords)).toEqual(['the', 'table', 'between', 'Europe', 'and', 'the', 'US']);
  });

  it('emits final results once and ignores later events for that result', () => {
    const onWords = vi.fn();
    startMic({ onWords }, FakeRecognition as RecognitionCtor);
    const r = FakeRecognition.instances[0];
    const first = finalResult('hello there');
    r.onresult?.({ results: [first], resultIndex: 0 });
    r.onresult?.({ results: [first], resultIndex: 0 });
    r.onresult?.({ results: [first, finalResult('second part')], resultIndex: 1 });
    expect(onWords.mock.calls).toEqual([
      [['hello', 'there']],
      [['second', 'part']],
    ]);
  });

  it('does not re-emit a final word that differs at an already emitted position', () => {
    const onWords = vi.fn();
    startMic({ onWords }, FakeRecognition as RecognitionCtor);
    const r = FakeRecognition.instances[0];
    r.onresult?.({ results: [interimResult('hi there')], resultIndex: 0 });
    r.onresult?.({ results: [interimResult('hi there')], resultIndex: 0 });
    r.onresult?.({ results: [finalResult('Hi Arun!!')], resultIndex: 0 });
    r.onresult?.({ results: [finalResult('Hi Arun!!'), finalResult('Welcome.')], resultIndex: 1 });
    expect(onWords.mock.calls).toEqual([[['hi']], [['Arun!!']], [['Welcome.']]]);
  });

  it('emits remaining final words even after a revised interim', () => {
    const onWords = vi.fn();
    startMic({ onWords }, FakeRecognition as RecognitionCtor);
    const r = FakeRecognition.instances[0];
    r.onresult?.({ results: [interimResult('hello there')], resultIndex: 0 });
    r.onresult?.({ results: [finalResult('hello world again')], resultIndex: 0 });
    expect(onWords.mock.calls).toEqual([[['hello', 'world', 'again']]]);
  });

  it('does not re-emit words when a transcript shrinks and grows back', () => {
    const onWords = vi.fn();
    startMic({ onWords }, FakeRecognition as RecognitionCtor);
    const r = FakeRecognition.instances[0];
    const updates = ['hello world', 'hello world', 'hello', 'hello world', 'hello world again', 'hello world again'];
    for (const text of updates) r.onresult?.({ results: [interimResult(text)], resultIndex: 0 });
    r.onresult?.({ results: [finalResult('hello world again')], resultIndex: 0 });
    expect(emittedWords(onWords)).toEqual(['hello', 'world', 'again']);
  });

  it('starts fresh after recognition restarts', () => {
    vi.useFakeTimers();
    try {
      const onWords = vi.fn();
      const mic = startMic({ onWords }, FakeRecognition as RecognitionCtor);
      FakeRecognition.instances[0].onresult?.({ results: [interimResult('hi there')], resultIndex: 0 });
      FakeRecognition.instances[0].onresult?.({ results: [interimResult('hi there')], resultIndex: 0 });
      FakeRecognition.instances[0].onend?.();
      vi.advanceTimersByTime(250);
      FakeRecognition.instances[1].onresult?.({ results: [interimResult('next time')], resultIndex: 0 });
      FakeRecognition.instances[1].onresult?.({ results: [interimResult('next time')], resultIndex: 0 });
      expect(emittedWords(onWords)).toEqual(['hi', 'there', 'next']);
      mic.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports each finalized result transcript once to onFinalSentence', () => {
    const onFinalSentence = vi.fn();
    startMic({ onWords: () => {}, onFinalSentence }, FakeRecognition as RecognitionCtor);
    const r = FakeRecognition.instances[0];
    r.onresult?.({ results: [interimResult('hello')], resultIndex: 0 });
    const done = finalResult('Hello world.');
    r.onresult?.({ results: [done], resultIndex: 0 });
    r.onresult?.({ results: [done], resultIndex: 0 });
    r.onresult?.({ results: [done, finalResult('Next sentence.')], resultIndex: 1 });
    expect(onFinalSentence.mock.calls).toEqual([['Hello world.'], ['Next sentence.']]);
  });

  it('uses the configured recognition language', () => {
    startMic({ onWords: () => {} }, FakeRecognition as RecognitionCtor, 'en-IN');
    expect(FakeRecognition.instances[0].lang).toBe('en-IN');
  });

  it('restarts when recognition ends', () => {
    vi.useFakeTimers();
    try {
      const mic = startMic({ onWords: () => {} }, FakeRecognition as RecognitionCtor);
      FakeRecognition.instances[0].onend?.();
      expect(FakeRecognition.instances).toHaveLength(1);
      vi.advanceTimersByTime(250);
      expect(FakeRecognition.instances).toHaveLength(2);
      expect(FakeRecognition.instances[1].started).toBe(1);
      expect(FakeRecognition.instances[1].continuous).toBe(true);
      mic.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not restart after stop()', () => {
    const mic = startMic({ onWords: () => {} }, FakeRecognition as RecognitionCtor);
    mic.stop();
    expect(FakeRecognition.instances).toHaveLength(1);
    expect(FakeRecognition.instances[0].stopped).toBe(1);
  });

  it('treats no-speech as normal silence, waits quietly and restarts', () => {
    vi.useFakeTimers();
    try {
      const onWords = vi.fn();
      const onError = vi.fn();
      const onStatus = vi.fn();
      const mic = startMic({ onWords, onError, onStatus }, FakeRecognition as RecognitionCtor);
      const first = FakeRecognition.instances[0];
      first.onstart?.();
      first.onerror?.({ error: 'no-speech' });
      expect(onError).not.toHaveBeenCalled();
      expect(onStatus).toHaveBeenLastCalledWith('waiting');
      first.onend?.();
      expect(onStatus.mock.calls.some(([status]) => String(status).startsWith('restarting'))).toBe(false);
      vi.advanceTimersByTime(250);
      const second = FakeRecognition.instances[1];
      second.onstart?.();
      expect(onStatus).toHaveBeenLastCalledWith('waiting');
      second.onresult?.({ results: [interimResult('hello there')], resultIndex: 0 });
      second.onresult?.({ results: [interimResult('hello there')], resultIndex: 0 });
      expect(onStatus).toHaveBeenLastCalledWith('listening');
      expect(emittedWords(onWords)).toEqual(['hello']);
      mic.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('passes other recognition errors through', () => {
    const onError = vi.fn();
    startMic({ onWords: () => {}, onError }, FakeRecognition as RecognitionCtor);
    FakeRecognition.instances[0].onerror?.({ error: 'network' });
    expect(onError).toHaveBeenCalledWith('network');
  });
});

describe('interim flush and session refresh', () => {
  it('flushes pending interim words 700 ms after the last event without a final', () => {
    vi.useFakeTimers();
    try {
      const onWords = vi.fn();
      const mic = startMic({ onWords }, FakeRecognition as RecognitionCtor);
      const r = FakeRecognition.instances[0];
      r.onresult?.({ results: [interimResult('hello there')], resultIndex: 0 });
      r.onresult?.({ results: [interimResult('hello there')], resultIndex: 0 });
      expect(emittedWords(onWords)).toEqual(['hello']);
      vi.advanceTimersByTime(699);
      expect(emittedWords(onWords)).toEqual(['hello']);
      vi.advanceTimersByTime(1);
      expect(emittedWords(onWords)).toEqual(['hello', 'there']);
      mic.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('flushes pending interim words before onend restarts recognition', () => {
    vi.useFakeTimers();
    try {
      const onWords = vi.fn();
      const mic = startMic({ onWords }, FakeRecognition as RecognitionCtor);
      const first = FakeRecognition.instances[0];
      first.onresult?.({ results: [interimResult('hello there')], resultIndex: 0 });
      first.onend?.();
      expect(emittedWords(onWords)).toEqual(['hello', 'there']);
      vi.advanceTimersByTime(250);
      expect(FakeRecognition.instances).toHaveLength(2);
      mic.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not let a shorter final swallow the next utterance', () => {
    const onWords = vi.fn();
    const mic = startMic({ onWords }, FakeRecognition as RecognitionCtor);
    const r = FakeRecognition.instances[0];
    r.onresult?.({ results: [interimResult('one two three')], resultIndex: 0 });
    r.onresult?.({ results: [interimResult('one two three')], resultIndex: 0 });
    r.onresult?.({ results: [finalResult('one two')], resultIndex: 0 });
    r.onresult?.({ results: [finalResult('one two'), finalResult('next words')], resultIndex: 1 });
    expect(emittedWords(onWords)).toEqual(['one', 'two', 'next', 'words']);
    mic.stop();
  });

  it('emits new words after the results list resets mid-session', () => {
    vi.useFakeTimers();
    try {
      const onWords = vi.fn();
      const mic = startMic({ onWords }, FakeRecognition as RecognitionCtor);
      const r = FakeRecognition.instances[0];
      r.onresult?.({ results: [interimResult('old words')], resultIndex: 0 });
      r.onresult?.({ results: [interimResult('old words')], resultIndex: 0 });
      r.onresult?.({ results: [interimResult('fresh start')], resultIndex: 0 });
      r.onresult?.({ results: [interimResult('fresh start')], resultIndex: 0 });
      vi.advanceTimersByTime(700);
      expect(emittedWords(onWords)).toEqual(['old', 'words', 'fresh', 'start']);
      mic.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('refreshes once after a final that arrives after 30 seconds of session time', () => {
    vi.useFakeTimers();
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const onWords = vi.fn();
      const mic = startMic({ onWords }, FakeRecognition as RecognitionCtor);
      const first = FakeRecognition.instances[0];
      first.onstart?.();
      for (let index = 0; index < 6; index += 1) {
        vi.advanceTimersByTime(5000);
        first.onresult?.({ results: [interimResult('warming')], resultIndex: 0 });
      }
      vi.advanceTimersByTime(1);
      first.onresult?.({ results: [finalResult('done')], resultIndex: 0 });
      expect(FakeRecognition.instances).toHaveLength(2);
      const lines = (logSpy.mock.calls as unknown[][]).map((call) => String(call[0]));
      expect(lines.filter((line) => line.includes('refresh after final'))).toHaveLength(1);
      const second = FakeRecognition.instances[1];
      second.onstart?.();
      second.onresult?.({ results: [finalResult('after refresh')], resultIndex: 0 });
      expect(emittedWords(onWords)).toContain('after');
      expect(emittedWords(onWords)).toContain('refresh');
      mic.stop();
    } finally {
      logSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('does not duplicate words when a final repeats flushed interim words', () => {
    vi.useFakeTimers();
    try {
      const onWords = vi.fn();
      const mic = startMic({ onWords }, FakeRecognition as RecognitionCtor);
      const r = FakeRecognition.instances[0];
      r.onresult?.({ results: [interimResult('hello there')], resultIndex: 0 });
      vi.advanceTimersByTime(700);
      expect(emittedWords(onWords)).toEqual(['hello', 'there']);
      r.onresult?.({ results: [finalResult('hello there')], resultIndex: 0 });
      r.onresult?.({ results: [finalResult('hello there')], resultIndex: 0 });
      expect(emittedWords(onWords)).toEqual(['hello', 'there']);
      mic.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
