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

export function startMic(handlers: MicHandlers, ctor?: RecognitionCtor): Mic {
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
    recognition.lang = 'en-US';

    recognition.onresult = (event) => {
      const words: string[] = [];
      for (let i = event.resultIndex ?? 0; i < event.results.length; i += 1) {
        const result = event.results[i];
        if (result.isFinal) {
          words.push(...result[0].transcript.split(/\s+/).filter(Boolean));
        }
      }
      if (words.length > 0) {
        handlers.onWords(words);
      }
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
