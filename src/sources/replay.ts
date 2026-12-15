export type WordHandler = (word: string, index: number) => void;

export interface ReplayOptions {
  wpm: number;
  onWord: WordHandler;
  signal?: AbortSignal;
}

export function splitWords(transcript: string): string[] {
  return transcript.split(/\s+/).filter(Boolean);
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function replayTranscript(
  transcript: string,
  options: ReplayOptions,
): Promise<void> {
  const words = splitWords(transcript);
  if (words.length === 0) {
    return;
  }
  const intervalMs = 60_000 / options.wpm;
  options.onWord(words[0], 0);
  for (let i = 1; i < words.length; i += 1) {
    if (options.signal?.aborted) {
      return;
    }
    await delay(intervalMs, options.signal);
    if (options.signal?.aborted) {
      return;
    }
    options.onWord(words[i], i);
  }
}
