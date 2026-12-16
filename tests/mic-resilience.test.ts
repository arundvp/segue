import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startMic, type RecognitionCtor, type RecognitionLike } from '../src/sources/mic';

class ScriptedRecognition implements RecognitionLike {
  static instances: ScriptedRecognition[] = [];
  static failStarts = 0;
  continuous = false;
  interimResults = false;
  lang = '';
  started = 0;
  stopped = 0;
  onstart: RecognitionLike['onstart'] = null;
  onresult: RecognitionLike['onresult'] = null;
  onend: RecognitionLike['onend'] = null;
  onerror: RecognitionLike['onerror'] = null;
  constructor() { ScriptedRecognition.instances.push(this); }
  start(): void {
    if (ScriptedRecognition.failStarts > 0) {
      ScriptedRecognition.failStarts -= 1;
      throw new Error('start failed');
    }
    this.started += 1;
  }
  stop(): void { this.stopped += 1; this.onend?.(); }
}

const finalResult = (text: string) => Object.assign([{ transcript: text }], { isFinal: true });
const ctor = ScriptedRecognition as RecognitionCtor;
let logSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers();
  ScriptedRecognition.instances = [];
  ScriptedRecognition.failStarts = 0;
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  logSpy.mockRestore();
});

describe('Chrome mic resilience', () => {
  it('restarts after recognition ends and keeps emitting', () => {
    const onWords = vi.fn();
    const mic = startMic({ onWords }, ctor);
    const first = ScriptedRecognition.instances[0];
    first.onstart?.();
    first.onresult?.({ results: [finalResult('one')], resultIndex: 0 });
    expect(onWords.mock.calls).toEqual([[['one']]]);
    first.onend?.();
    expect(ScriptedRecognition.instances).toHaveLength(1);
    vi.advanceTimersByTime(249);
    expect(ScriptedRecognition.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(ScriptedRecognition.instances).toHaveLength(2);
    const second = ScriptedRecognition.instances[1];
    second.onstart?.();
    second.onresult?.({ results: [finalResult('two')], resultIndex: 0 });
    expect(onWords.mock.calls).toEqual([[['one']], [['two']]]);
    mic.stop();
  });

  it('retries a throwing start with growing delays', () => {
    ScriptedRecognition.failStarts = 2;
    const onError = vi.fn();
    const onStatus = vi.fn();
    const mic = startMic({ onWords: () => {}, onError, onStatus }, ctor);
    expect(ScriptedRecognition.instances).toHaveLength(1);
    expect(ScriptedRecognition.instances[0].started).toBe(0);
    expect(onError).toHaveBeenCalledWith('start failed');
    expect(onStatus.mock.calls.some(([s]) => String(s).includes('restarting'))).toBe(true);
    vi.advanceTimersByTime(249);
    expect(ScriptedRecognition.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(ScriptedRecognition.instances).toHaveLength(2);
    expect(ScriptedRecognition.instances[1].started).toBe(0);
    vi.advanceTimersByTime(499);
    expect(ScriptedRecognition.instances).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(ScriptedRecognition.instances).toHaveLength(3);
    expect(ScriptedRecognition.instances[2].started).toBe(1);
    mic.stop();
  });

  it('trips the watchdog after eight silent seconds and starts a fresh session', () => {
    const onStatus = vi.fn();
    const mic = startMic({ onWords: () => {}, onStatus }, ctor);
    const first = ScriptedRecognition.instances[0];
    first.onstart?.();
    vi.advanceTimersByTime(7999);
    expect(ScriptedRecognition.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(ScriptedRecognition.instances).toHaveLength(2);
    expect(first.stopped).toBe(1);
    expect(onStatus.mock.calls.some(([s]) => String(s).includes('restarting (no results for 8s)'))).toBe(true);
    mic.stop();
  });

  it('does not restart after not-allowed and shows the mic error', () => {
    const onStatus = vi.fn();
    const onError = vi.fn();
    const mic = startMic({ onWords: () => {}, onStatus, onError }, ctor);
    const first = ScriptedRecognition.instances[0];
    first.onstart?.();
    first.onerror?.({ error: 'not-allowed' });
    expect(onError).toHaveBeenCalledWith('not-allowed');
    expect(onStatus).toHaveBeenCalledWith('mic error: not-allowed');
    vi.advanceTimersByTime(20000);
    expect(ScriptedRecognition.instances).toHaveLength(1);
    mic.stop();
  });

  it('logs onstart, onend and onerror with timestamps', () => {
    const mic = startMic({ onWords: () => {} }, ctor);
    const first = ScriptedRecognition.instances[0];
    first.onstart?.();
    first.onerror?.({ error: 'no-speech' });
    first.onend?.();
    const lines = (logSpy.mock.calls as unknown[][]).map((call) => String(call[0]));
    expect(lines.some((line: string) => /^\[mic \d{4}-\d\d-\d\dT/.test(line) && line.includes('onstart'))).toBe(true);
    expect(lines.some((line: string) => line.includes('onerror no-speech'))).toBe(true);
    expect(lines.some((line: string) => line.includes('onend'))).toBe(true);
    mic.stop();
  });
});
