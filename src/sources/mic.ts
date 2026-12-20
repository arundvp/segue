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
const QUIET_FLUSH_MS = 700;
const REFRESH_AFTER_MS = 30000;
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
  let currentFlush: (() => void) | null = null;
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
  const armWatchdog = (recognition: RecognitionLike, flush: () => void): void => {
    clearWatchdog();
    watchdogTimer = setTimeout(() => {
      if (stopped || fatal || current !== recognition) return;
      log('watchdog: no result for ' + WATCHDOG_MS + 'ms');
      flush();
      clearWatchdog();
      recognition.onend = null;
      recognition.onerror = null;
      current = null;
      currentFlush = null;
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
    const openedAt = Date.now();
    let errorReason = '';
    let quietTimer: ReturnType<typeof setTimeout> | null = null;
    let previousResultsLength = 0;
    let refreshRequested = false;

    interface ResultState {
      emitted: number;
      emittedWords: string[];
      previous: string[];
      words: string[];
      final: boolean;
      finalText: string;
    }
    const states = new Map<number, ResultState>();
    const newState = (): ResultState => ({
      emitted: 0, emittedWords: [], previous: [], words: [], final: false, finalText: '',
    });
    const clearQuiet = (): void => {
      if (quietTimer !== null) { clearTimeout(quietTimer); quietTimer = null; }
    };
    const emitFresh = (fresh: string[]): void => {
      if (fresh.length === 0) return;
      waiting = false;
      errorReason = '';
      if (!stopped && !fatal) handlers.onStatus?.('listening');
      handlers.onWords(fresh);
    };
    const flushState = (state: ResultState, fresh: string[]): void => {
      if (state.final) return;
      const pending = state.words.slice(state.emitted);
      if (pending.length === 0) return;
      fresh.push(...pending);
      state.emittedWords.push(...pending);
      state.emitted = state.words.length;
      state.previous = [...state.words];
    };
    const flushPendingInterim = (): void => {
      clearQuiet();
      if (current !== recognition) return;
      const fresh: string[] = [];
      const indices = [...states.keys()].sort((a, b) => a - b);
      for (const index of indices) {
        const state = states.get(index);
        if (state) flushState(state, fresh);
      }
      emitFresh(fresh);
    };
    const armQuiet = (): void => {
      clearQuiet();
      const pending = [...states.values()].some((state) => !state.final && state.words.length > state.emitted);
      if (!pending) return;
      quietTimer = setTimeout(() => {
        quietTimer = null;
        if (current !== recognition) return;
        flushPendingInterim();
      }, QUIET_FLUSH_MS);
    };
    const normalized = (word: string): string => word.toLowerCase().replace(/[^a-z0-9]/g, '');

    recognition.onstart = () => {
      log('onstart');
      if (current !== recognition) return;
      retryDelay = RETRY_MS;
      handlers.onStatus?.(waiting ? 'waiting' : 'listening');
      armWatchdog(recognition, flushPendingInterim);
    };
    recognition.onresult = (event) => {
      if (current !== recognition) return;
      armWatchdog(recognition, flushPendingInterim);
      clearQuiet();
      const fresh: string[] = [];
      const results = event.results;
      const resultsLength = results.length;
      if (resultsLength === 0) {
        for (const index of [...states.keys()].sort((a, b) => a - b)) {
          const state = states.get(index);
          if (state) flushState(state, fresh);
        }
        states.clear();
      } else {
        for (const key of [...states.keys()]) {
          if (key >= resultsLength) states.delete(key);
        }
      }
      let hasFinal = false;
      for (let i = 0; i < resultsLength; i += 1) {
        const result = results[i];
        const text = result[0].transcript.trim();
        const words = text.split(/\s+/).filter(Boolean);
        let state = states.get(i);
        if (!state) {
          state = newState();
          states.set(i, state);
        }
        if (result.isFinal) {
          hasFinal = true;
          if (state.final) {
            if (text === state.finalText) continue;
            flushState(state, fresh);
            state = newState();
            states.set(i, state);
          }
          const remaining = state.emitted < words.length ? words.slice(state.emitted) : [];
          if (remaining.length > 0) {
            fresh.push(...remaining);
            state.emittedWords.push(...remaining);
            state.emitted = words.length;
          }
          state.words = words;
          state.previous = words;
          state.final = true;
          state.finalText = text;
          if (text) handlers.onFinalSentence?.(text);
        } else {
          if (state.final) {
            state = newState();
            states.set(i, state);
          } else if (state.emittedWords.length > 0) {
            const firstChanged = normalized(state.emittedWords[0]) !== normalized(words[0] ?? '');
            const shrank = resultsLength < previousResultsLength;
            if (firstChanged || shrank) {
              flushState(state, fresh);
              state = newState();
              states.set(i, state);
            }
          }
          let index = state.emitted;
          while (index < words.length - 1) {
            const stable = index < state.previous.length && state.previous[index] === words[index];
            const wasLast = index === state.previous.length - 1;
            if (!stable && !wasLast) break;
            fresh.push(words[index]);
            state.emittedWords.push(words[index]);
            index += 1;
          }
          state.emitted = index;
          state.words = words;
          state.previous = words;
        }
      }
      previousResultsLength = resultsLength;
      emitFresh(fresh);
      if (hasFinal && !refreshRequested && Date.now() - openedAt > REFRESH_AFTER_MS) {
        flushPendingInterim();
        refreshRequested = true;
        clearWatchdog();
        clearQuiet();
        try {
          recognition.stop();
        } catch {
          current = null;
          currentFlush = null;
          scheduleRestart('refresh after final', 0);
        }
        return;
      }
      armQuiet();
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
        flushPendingInterim();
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
      flushPendingInterim();
      clearWatchdog();
      clearQuiet();
      current = null;
      currentFlush = null;
      if (stopped || fatal) return;
      if (refreshRequested) {
        refreshRequested = false;
        log('refresh after final');
        open();
        return;
      }
      scheduleRestart(errorReason ? 'error: ' + errorReason : 'session ended', RETRY_MS);
    };

    current = recognition;
    currentFlush = flushPendingInterim;
    try {
      recognition.start();
      armWatchdog(recognition, flushPendingInterim);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log('start error: ' + message);
      current = null;
      currentFlush = null;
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
      currentFlush?.();
      current = null;
      currentFlush = null;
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
