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

  it('emits words from final results and ignores interim ones', () => {
    const onWords = vi.fn();
    startMic({ onWords }, FakeRecognition as RecognitionCtor);
    const r = FakeRecognition.instances[0];
    r.onresult?.({ results: [finalResult('hello world')] });
    r.onresult?.({ results: [interimResult('half a sentence')] });
    expect(onWords).toHaveBeenCalledTimes(1);
    expect(onWords).toHaveBeenCalledWith(['hello', 'world']);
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
