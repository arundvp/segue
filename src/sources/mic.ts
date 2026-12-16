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
  onFinalSentence?(text: string): void;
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

    let emitted = 0;
    let previous: string[] = [];
    const seenFinal = new Set<number>();

    recognition.onresult = (event) => {
      const finalWords: string[] = [];
      const interimWords: string[] = [];
      for (let i = 0; i < event.results.length; i += 1) {
        const result = event.results[i];
        const text = result[0].transcript.trim();
        const words = text.split(/\s+/).filter(Boolean);
        if (result.isFinal) {
          finalWords.push(...words);
          if (!seenFinal.has(i)) {
            seenFinal.add(i);
            if (text) handlers.onFinalSentence?.(text);
          }
        } else {
          interimWords.push(...words);
        }
      }
      const all = [...finalWords, ...interimWords];
      const finalCount = finalWords.length;
      const fresh: string[] = [];
      while (emitted < all.length) {
        const inFinal = emitted < finalCount;
        const stable = emitted < previous.length && previous[emitted] === all[emitted];
        if (!inFinal && !stable) break;
        fresh.push(all[emitted]);
        emitted += 1;
      }
      previous = all;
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
