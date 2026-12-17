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
  onstart?: (() => void) | null;
  onresult: ((event: RecognitionEvent) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
}

export type RecognitionCtor = new () => RecognitionLike;

export interface MicHandlers {
  onWords(words: string[]): void;
  onFinalSentence?(text: string): void;
  onError?(message: string): void;
  onStatus?(status: string): void;
}

export interface Mic {
  stop(): void;
}

const WATCHDOG_MS = 8000;
const RETRY_MS = 250;
const MAX_RETRY_MS = 5000;
const FATAL = new Set(['not-allowed', 'service-not-allowed']);

export function startMic(handlers: MicHandlers, ctor?: RecognitionCtor, lang = 'en-US'): Mic {
  const Recognition = ctor ?? defaultRecognition();
  if (!Recognition) {
    throw new Error('Speech recognition is not available in this browser');
  }

  let stopped = false;
  let fatal = false;
  let waiting = false;
  let current: RecognitionLike | null = null;
  let retryDelay = RETRY_MS;
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  let watchdogTimer: ReturnType<typeof setTimeout> | null = null;

  const log = (event: string): void => {
    console.log('[mic ' + new Date().toISOString() + '] ' + event);
  };
  const clearWatchdog = (): void => {
    if (watchdogTimer !== null) { clearTimeout(watchdogTimer); watchdogTimer = null; }
  };
  const clearRestart = (): void => {
    if (restartTimer !== null) { clearTimeout(restartTimer); restartTimer = null; }
  };
  const scheduleRestart = (reason: string, delay: number): void => {
    if (stopped || fatal) return;
    clearRestart();
    if (!waiting) handlers.onStatus?.('restarting (' + reason + ')');
    log('restart in ' + delay + 'ms: ' + reason);
    if (delay <= 0) { open(); return; }
    restartTimer = setTimeout(() => { restartTimer = null; open(); }, delay);
  };
  const armWatchdog = (recognition: RecognitionLike): void => {
    clearWatchdog();
    watchdogTimer = setTimeout(() => {
      if (stopped || fatal || current !== recognition) return;
      log('watchdog: no result for ' + WATCHDOG_MS + 'ms');
      clearWatchdog();
      recognition.onend = null;
      recognition.onerror = null;
      current = null;
      try { recognition.stop(); } catch { /* ignore */ }
      scheduleRestart('no results for 8s', 0);
    }, WATCHDOG_MS);
  };

  const open = (): void => {
    if (stopped || fatal) return;
    clearWatchdog();
    const recognition = new Recognition();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = lang;
    let emitted = 0;
    let previous: string[] = [];
    let errorReason = '';
    const seenFinal = new Set<number>();

    recognition.onstart = () => {
      log('onstart');
      if (current !== recognition) return;
      retryDelay = RETRY_MS;
      handlers.onStatus?.(waiting ? 'waiting' : 'listening');
      armWatchdog(recognition);
    };
    recognition.onresult = (event) => {
      if (current !== recognition) return;
      armWatchdog(recognition);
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
        if (!inFinal) {
          if (emitted >= all.length - 1) break;
          const stable = emitted < previous.length && previous[emitted] === all[emitted];
          const wasLast = emitted === previous.length - 1;
          if (!stable && !wasLast) break;
        }
        fresh.push(all[emitted]);
        emitted += 1;
      }
      previous = all;
      if (fresh.length > 0) {
        waiting = false;
        errorReason = '';
        handlers.onStatus?.('listening');
        handlers.onWords(fresh);
      }
    };
    recognition.onerror = (event) => {
      log('onerror ' + event.error);
      if (event.error === 'no-speech') {
        waiting = true;
        errorReason = 'no-speech';
        handlers.onStatus?.('waiting');
        return;
      }
      waiting = false;
      errorReason = event.error;
      handlers.onError?.(event.error);
      if (FATAL.has(event.error)) {
        fatal = true;
        clearWatchdog();
        clearRestart();
        handlers.onStatus?.('mic error: ' + event.error);
      } else {
        handlers.onStatus?.('mic error: ' + event.error);
      }
    };
    recognition.onend = () => {
      log('onend');
      if (current !== recognition) return;
      clearWatchdog();
      current = null;
      if (stopped || fatal) return;
      scheduleRestart(errorReason ? 'error: ' + errorReason : 'session ended', RETRY_MS);
    };

    current = recognition;
    try {
      recognition.start();
      armWatchdog(recognition);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log('start error: ' + message);
      current = null;
      waiting = false;
      handlers.onError?.(message);
      scheduleRestart('start failed: ' + message, retryDelay);
      retryDelay = Math.min(MAX_RETRY_MS, retryDelay * 2);
    }
  };

  open();

  return {
    stop(): void {
      stopped = true;
      clearWatchdog();
      clearRestart();
      const recognition = current;
      current = null;
      try { recognition?.stop(); } catch { /* ignore */ }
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
