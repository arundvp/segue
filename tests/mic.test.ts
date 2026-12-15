import { beforeEach, describe, expect, it, vi } from 'vitest';
import { startMic, type RecognitionCtor, type RecognitionLike } from '../src/sources/mic';

class FakeRecognition implements RecognitionLike {
  static instances: FakeRecognition[] = [];
  continuous = false;
  interimResults = false;
  lang = '';
  started = 0;
  stopped = 0;
  onresult: RecognitionLike['onresult'] = null;
  onend: RecognitionLike['onend'] = null;
  onerror: RecognitionLike['onerror'] = null;

  constructor() {
    FakeRecognition.instances.push(this);
  }

  start(): void {
    this.started += 1;
  }

  stop(): void {
    this.stopped += 1;
    this.onend?.();
  }
}

const finalResult = (text: string) => Object.assign([{ transcript: text }], { isFinal: true });
const interimResult = (text: string) =>
  Object.assign([{ transcript: text }], { isFinal: false });

beforeEach(() => {
  FakeRecognition.instances = [];
});

describe('startMic', () => {
  it('configures continuous interim recognition and starts it', () => {
    startMic({ onWords: () => {} }, FakeRecognition as RecognitionCtor);
    const r = FakeRecognition.instances[0];
    expect(r.continuous).toBe(true);
    expect(r.interimResults).toBe(true);
    expect(r.lang).toBe('en-US');
    expect(r.started).toBe(1);
  });

  it('emits interim words once and does not repeat them when finalized', () => {
    const onWords = vi.fn();
    startMic({ onWords }, FakeRecognition as RecognitionCtor);
    const r = FakeRecognition.instances[0];
    r.onresult?.({ results: [interimResult('hello')] });
    r.onresult?.({ results: [finalResult('hello world')] });
    expect(onWords.mock.calls).toEqual([[['hello']], [['world']]]);
  });

  it('emits only the results finalized since the last event', () => {
    const onWords = vi.fn();
    startMic({ onWords }, FakeRecognition as RecognitionCtor);
    const r = FakeRecognition.instances[0];
    const first = finalResult('hello there');
    r.onresult?.({ results: [first], resultIndex: 0 });
    r.onresult?.({ results: [first, finalResult('second part')], resultIndex: 1 });
    expect(onWords).toHaveBeenCalledTimes(2);
    expect(onWords.mock.calls[0][0]).toEqual(['hello', 'there']);
    expect(onWords.mock.calls[1][0]).toEqual(['second', 'part']);
  });

  it('keeps emitting after Chrome capitalizes or punctuates a sent word', () => {
    const onWords = vi.fn();
    startMic({ onWords }, FakeRecognition as RecognitionCtor);
    const r = FakeRecognition.instances[0];
    r.onresult?.({ results: [interimResult('hi')] });
    r.onresult?.({ results: [finalResult('Hi Arun!!')] });
    r.onresult?.({ results: [finalResult('Hi Arun!!'), finalResult('Welcome.')] });
    expect(onWords.mock.calls).toEqual([
      [['hi']],
      [['Arun!!']],
      [['Welcome.']],
    ]);
  });

  it('continues after a revised transcript instead of stalling', () => {
    const onWords = vi.fn();
    startMic({ onWords }, FakeRecognition as RecognitionCtor);
    const r = FakeRecognition.instances[0];
    r.onresult?.({ results: [interimResult('hello there')] });
    r.onresult?.({ results: [finalResult('hello world again')] });
    r.onresult?.({ results: [finalResult('hello world again'), interimResult('next')] });
    expect(onWords.mock.calls).toEqual([
      [['hello', 'there']],
      [['again']],
      [['next']],
    ]);
  });

  it('does not re-emit words when a transcript shrinks and grows back', () => {
    const onWords = vi.fn();
    startMic({ onWords }, FakeRecognition as RecognitionCtor);
    const r = FakeRecognition.instances[0];
    r.onresult?.({ results: [interimResult('hello world')] });
    r.onresult?.({ results: [interimResult('hello')] });
    r.onresult?.({ results: [interimResult('hello world')] });
    r.onresult?.({ results: [interimResult('hello world again')] });
    expect(onWords.mock.calls).toEqual([
      [['hello', 'world']],
      [['again']],
    ]);
  });

  it('starts fresh after recognition restarts', () => {
    const onWords = vi.fn();
    startMic({ onWords }, FakeRecognition as RecognitionCtor);
    FakeRecognition.instances[0].onresult?.({ results: [interimResult('hi')] });
    FakeRecognition.instances[0].onend?.();
    FakeRecognition.instances[1].onresult?.({ results: [interimResult('next')] });
    expect(onWords.mock.calls).toEqual([
      [['hi']],
      [['next']],
    ]);
  });

  it('uses the configured recognition language', () => {
    startMic({ onWords: () => {} }, FakeRecognition as RecognitionCtor, 'en-IN');
    expect(FakeRecognition.instances[0].lang).toBe('en-IN');
  });

  it('restarts when recognition ends', () => {
    startMic({ onWords: () => {} }, FakeRecognition as RecognitionCtor);
    FakeRecognition.instances[0].onend?.();
    expect(FakeRecognition.instances).toHaveLength(2);
    expect(FakeRecognition.instances[1].started).toBe(1);
    expect(FakeRecognition.instances[1].continuous).toBe(true);
  });

  it('does not restart after stop()', () => {
    const mic = startMic({ onWords: () => {} }, FakeRecognition as RecognitionCtor);
    mic.stop();
    expect(FakeRecognition.instances).toHaveLength(1);
    expect(FakeRecognition.instances[0].stopped).toBe(1);
  });

  it('passes recognition errors through', () => {
    const onError = vi.fn();
    startMic({ onWords: () => {}, onError }, FakeRecognition as RecognitionCtor);
    FakeRecognition.instances[0].onerror?.({ error: 'no-speech' });
    expect(onError).toHaveBeenCalledWith('no-speech');
  });
});
