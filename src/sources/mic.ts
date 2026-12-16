export interface RecognitionResult {
  isFinal: boolean;
  length: number;
  [index: number]: { transcript: string };
}

export interface RecognitionEvent {
  results: ArrayLike<RecognitionResult>;
  resultIndex?: number;
}

export interface RecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  onresult: ((event: RecognitionEvent) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
}

export type RecognitionCtor = new () => RecognitionLike;

export interface MicHandlers {
  onWords(words: string[]): void;
  onError?(message: string): void;
}

export interface Mic {
  stop(): void;
}

export function startMic(handlers: MicHandlers, ctor?: RecognitionCtor, lang = 'en-US'): Mic {
  const Recognition = ctor ?? defaultRecognition();
  if (!Recognition) {
    throw new Error('Speech recognition is not available in this browser');
  }

  let stopped = false;
  let current: RecognitionLike | null = null;

  const open = (): void => {
    const recognition = new Recognition();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = lang;

    interface ResultState {
      emitted: string[];
      prev: string[];
      final: boolean;
    }
    const states = new Map<number, ResultState>();

    recognition.onresult = (event) => {
      const fresh: string[] = [];
      const start = event.resultIndex ?? 0;
      for (let i = start; i < event.results.length; i += 1) {
        const result = event.results[i];
        const words = result[0].transcript.split(/\s+/).filter(Boolean);
        const state = states.get(i) ?? { emitted: [], prev: [], final: false };
        if (state.final) continue;
        if (result.isFinal) {
          const remaining = words.slice(state.emitted.length);
          state.emitted = [...state.emitted, ...remaining];
          state.final = true;
          state.prev = [];
          states.set(i, state);
          fresh.push(...remaining);
          continue;
        }
        const stable: string[] = [];
        for (let p = state.emitted.length; p < words.length; p += 1) {
          if (p < state.prev.length && words[p] === state.prev[p]) stable.push(words[p]);
          else break;
        }
        if (stable.length > 0) {
          state.emitted = [...state.emitted, ...stable];
          fresh.push(...stable);
        }
        state.prev = words;
        states.set(i, state);
      }
      if (fresh.length > 0) handlers.onWords(fresh);
    };

    recognition.onerror = (event) => handlers.onError?.(event.error);
    recognition.onend = () => {
      if (!stopped) {
        open();
      }
    };

    recognition.start();
    current = recognition;
  };

  open();

  return {
    stop(): void {
      stopped = true;
      current?.stop();
    },
  };
}

function defaultRecognition(): RecognitionCtor | undefined {
  const scope = globalThis as unknown as {
    webkitSpeechRecognition?: RecognitionCtor;
    SpeechRecognition?: RecognitionCtor;
  };
  return scope.webkitSpeechRecognition ?? scope.SpeechRecognition;
}
