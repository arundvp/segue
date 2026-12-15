import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { replayTranscript, splitWords } from '../src/sources/replay';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('splitWords', () => {
  it('splits on whitespace and ignores blank lines', () => {
    expect(splitWords('one two\n\n three\tfour ')).toEqual(['one', 'two', 'three', 'four']);
  });
});

describe('replayTranscript', () => {
  it('emits the first word at once, then one per interval', async () => {
    const heard: string[] = [];
    const done = replayTranscript('a b c d', { wpm: 120, onWord: (w) => heard.push(w) });
    expect(heard).toEqual(['a']);
    await vi.advanceTimersByTimeAsync(500);
    expect(heard).toEqual(['a', 'b']);
    await vi.advanceTimersByTimeAsync(1000);
    expect(heard).toEqual(['a', 'b', 'c', 'd']);
    await done;
  });

  it('paces by words per minute', async () => {
    const heard: string[] = [];
    const done = replayTranscript('a b c', { wpm: 60, onWord: (w) => heard.push(w) });
    await vi.advanceTimersByTimeAsync(999);
    expect(heard).toEqual(['a']);
    await vi.advanceTimersByTimeAsync(1);
    expect(heard).toEqual(['a', 'b']);
    await vi.advanceTimersByTimeAsync(1000);
    expect(heard).toEqual(['a', 'b', 'c']);
    await done;
  });

  it('reports each word with its index', async () => {
    const seen: Array<[string, number]> = [];
    const done = replayTranscript('x y', {
      wpm: 600,
      onWord: (word, index) => seen.push([word, index]),
    });
    await vi.advanceTimersByTimeAsync(100);
    await done;
    expect(seen).toEqual([
      ['x', 0],
      ['y', 1],
    ]);
  });

  it('resolves at once for an empty transcript', async () => {
    const heard: string[] = [];
    await replayTranscript('  \n ', { wpm: 120, onWord: (w) => heard.push(w) });
    expect(heard).toEqual([]);
  });

  it('stops emitting when aborted', async () => {
    const control = new AbortController();
    const heard: string[] = [];
    const done = replayTranscript('a b c', {
      wpm: 60,
      onWord: (w) => heard.push(w),
      signal: control.signal,
    });
    control.abort();
    await vi.advanceTimersByTimeAsync(10000);
    await done;
    expect(heard).toEqual(['a']);
  });
});
