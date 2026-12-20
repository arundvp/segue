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
  onPending?(words: string[]): void;
  onFinalSentence?(text: string): void;
  onError?(message: string): void;
  onStatus?(status: string): void;
}

export interface Mic {
  stop(): void;
}

type MicLogType = 'start' | 'result' | 'end' | 'error' | 'watchdog' | 'restart' | 'emit';

interface MicLogEntry {
  time: string;
  session: number;
  type: MicLogType;
  [key: string]: unknown;
}

const WATCHDOG_MS = 8000;
const WATCHDOG_GRACE_MS = 1500;
const QUIET_FLUSH_MS = 700;
const RETRY_MS = 250;
const MAX_RETRY_MS = 5000;
const MAX_MIC_LOG_EVENTS = 6000;
const FATAL = new Set(['not-allowed', 'service-not-allowed']);

let micLog: MicLogEntry[] = [];
let micLogGeneration = 0;
let micSpeechLang = 'en-US';

export function micLogJson(): string {
  const userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  return JSON.stringify({ userAgent, speechLanguage: micSpeechLang, events: micLog });
}

function installMicLogHook(): void {
  if (typeof window === 'undefined') return;
  (window as unknown as { segueMicLog?: () => string }).segueMicLog = micLogJson;
}

installMicLogHook();

function normalizedWord(word: string): string {
  return word.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function startMic(handlers: MicHandlers, ctor?: RecognitionCtor, lang = 'en-US'): Mic {
  const Recognition = ctor ?? defaultRecognition();
  if (!Recognition) {
    throw new Error('Speech recognition is not available in this browser');
  }

  const generation = ++micLogGeneration;
  micLog = [];
  micSpeechLang = lang;
  installMicLogHook();

  let stopped = false;
  let fatal = false;
  let waiting = false;
  let current: RecognitionLike | null = null;
  let retryDelay = RETRY_MS;
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  let watchdogTimer: ReturnType<typeof setTimeout> | null = null;
  let graceTimer: ReturnType<typeof setTimeout> | null = null;
  let flushCurrent: (() => void) | null = null;
  let sessionNumber = 0;

  const log = (event: string): void => {
    console.log('[mic ' + new Date().toISOString() + '] ' + event);
  };
  const record = (session: number, type: MicLogType, extra: Record<string, unknown> = {}): void => {
    if (generation !== micLogGeneration) return;
    micLog.push({ time: new Date().toISOString(), session, type, ...extra });
    if (micLog.length > MAX_MIC_LOG_EVENTS) {
      micLog.splice(0, micLog.length - MAX_MIC_LOG_EVENTS);
    }
  };
  const clearWatchdog = (): void => {
    if (watchdogTimer !== null) { clearTimeout(watchdogTimer); watchdogTimer = null; }
  };
  const clearRestart = (): void => {
    if (restartTimer !== null) { clearTimeout(restartTimer); restartTimer = null; }
  };
  const clearGrace = (): void => {
    if (graceTimer !== null) { clearTimeout(graceTimer); graceTimer = null; }
  };

  const scheduleRestart = (reason: string, delay: number): void => {
    if (stopped || fatal) return;
    clearRestart();
    if (!waiting) handlers.onStatus?.('restarting (' + reason + ')');
    log('restart in ' + delay + 'ms: ' + reason);
    if (delay <= 0) { open(reason); return; }
    restartTimer = setTimeout(() => { restartTimer = null; open(reason); }, delay);
  };

  const open = (reason = ''): void => {
    if (stopped || fatal) return;
    clearWatchdog();
    clearGrace();
    sessionNumber += 1;
    const session = sessionNumber;
    if (session > 1) {
      record(session, 'restart', reason ? { reason } : {});
    }
    const recognition = new Recognition();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = lang;

    let passed: string[] = [];
    let latestRaw: string[] = [];
    let latestNorm: string[] = [];
    let previousNorm: string[] = [];
    let lastFinalTexts: string[] = [];
    let quietTimer: ReturnType<typeof setTimeout> | null = null;
    let errorReason = '';
    let closing = false;
    let ended = false;

    const clearQuiet = (): void => {
      if (quietTimer !== null) { clearTimeout(quietTimer); quietTimer = null; }
    };
    const emitWords = (words: string[]): void => {
      if (words.length === 0) return;
      record(session, 'emit', { words });
      if (!closing && !stopped && !fatal) {
        waiting = false;
        errorReason = '';
        handlers.onStatus?.('listening');
      }
      handlers.onWords(words);
    };
    const notifyPending = (): void => {
      const pending = passed.length < latestRaw.length ? latestRaw.slice(passed.length) : [];
      handlers.onPending?.(pending);
    };
    const flushPending = (): void => {
      clearQuiet();
      if (passed.length < latestNorm.length) {
        const fresh = latestRaw.slice(passed.length);
        if (fresh.length > 0) {
          passed = latestNorm.slice();
          previousNorm = latestNorm.slice();
          emitWords(fresh);
        }
      }
      notifyPending();
    };
    flushCurrent = flushPending;
    const scheduleQuiet = (): void => {
      clearQuiet();
      if (stopped || fatal) return;
      quietTimer = setTimeout(() => {
        quietTimer = null;
        if (stopped || fatal || current !== recognition) return;
        flushPending();
      }, QUIET_FLUSH_MS);
    };
    const notifyFinalTexts = (texts: string[]): void => {
      let common = 0;
      while (common < texts.length && common < lastFinalTexts.length && texts[common] === lastFinalTexts[common]) {
        common += 1;
      }
      for (let index = common; index < texts.length; index += 1) {
        if (texts[index]) handlers.onFinalSentence?.(texts[index]);
      }
      lastFinalTexts = texts;
    };

    const armWatchdog = (): void => {
      clearWatchdog();
      watchdogTimer = setTimeout(() => {
        watchdogTimer = null;
        if (stopped || fatal || current !== recognition || closing) return;
        log('watchdog: no result for ' + WATCHDOG_MS + 'ms');
        record(session, 'watchdog');
        closing = true;
        flushPending();
        if (stopped || fatal || current !== recognition) return;
        handlers.onStatus?.('restarting (no results for 8s)');
        clearGrace();
        graceTimer = setTimeout(() => {
          graceTimer = null;
          if (current !== recognition) return;
          flushPending();
          if (stopped || fatal || current !== recognition) return;
          log('watchdog: no onend after ' + WATCHDOG_GRACE_MS + 'ms, starting a fresh session');
          clearWatchdog();
          clearQuiet();
          current = null;
          closing = false;
          if (stopped || fatal) return;
          scheduleRestart('no results for 8s', 0);
        }, WATCHDOG_GRACE_MS);
        try {
          recognition.stop();
        } catch {
          /* ignore */
        }
      }, WATCHDOG_MS);
    };

    recognition.onstart = () => {
      log('onstart');
      if (current !== recognition) return;
      record(session, 'start');
      retryDelay = RETRY_MS;
      handlers.onStatus?.(waiting ? 'waiting' : 'listening');
      armWatchdog();
    };
    recognition.onresult = (event) => {
      if (current !== recognition) return;
      const resultIndex = event.resultIndex ?? 0;
      const loggedResults: Array<[boolean, string]> = [];
      for (let index = resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        loggedResults.push([Boolean(result?.isFinal), result?.[0]?.transcript ?? '']);
      }
      record(session, 'result', {
        resultIndex,
        length: event.results.length,
        results: loggedResults,
      });
      if (!closing) armWatchdog();

      const finalRaw: string[] = [];
      const interimRaw: string[] = [];
      const finalTexts: string[] = [];
      for (let index = 0; index < event.results.length; index += 1) {
        const result = event.results[index];
        const text = (result?.[0]?.transcript ?? '').trim();
        const words = text.split(/\s+/).filter((word) => normalizedWord(word) !== '');
        if (result?.isFinal) {
          finalRaw.push(...words);
          finalTexts.push(text);
        } else {
          interimRaw.push(...words);
        }
      }
      notifyFinalTexts(finalTexts);

      const allRaw = [...finalRaw, ...interimRaw];
      const allNorm = allRaw.map(normalizedWord);
      if (allNorm.length === 0) {
        if (passed.length < latestNorm.length) scheduleQuiet();
        notifyPending();
        return;
      }

      let start: number;
      if (passed.length === 0) {
        start = 0;
      } else {
        const anchorLength = Math.min(3, passed.length);
        const expected = passed.length - anchorLength;
        const matchesAt = (candidate: number): boolean => {
          if (candidate < 0 || candidate + anchorLength > allNorm.length) return false;
          for (let offset = 0; offset < anchorLength; offset += 1) {
            if (allNorm[candidate + offset] !== passed[expected + offset]) return false;
          }
          return true;
        };
        let found = -1;
        if (matchesAt(expected)) {
          found = expected;
        } else {
          for (let distance = 1; distance <= 3 && found < 0; distance += 1) {
            if (matchesAt(expected - distance)) found = expected - distance;
            else if (matchesAt(expected + distance)) found = expected + distance;
          }
          if (found < 0) {
            let bestDistance = Number.POSITIVE_INFINITY;
            for (let candidate = 0; candidate + anchorLength <= allNorm.length; candidate += 1) {
              if (!matchesAt(candidate)) continue;
              const distance = Math.abs(candidate - expected);
              if (distance < bestDistance || (distance === bestDistance && candidate > found)) {
                found = candidate;
                bestDistance = distance;
              }
            }
          }
        }
        if (found >= 0) {
          start = found + anchorLength;
          passed = allNorm.slice(0, start);
        } else {
          const shorter = allNorm.length < passed.length;
          const startsDifferent = allNorm[0] !== passed[0];
          if (shorter && startsDifferent) {
            start = 0;
            passed = [];
          } else {
            start = passed.length;
            if (allNorm.length >= start) passed = allNorm.slice(0, start);
          }
        }
      }

      let end = start;
      while (end < allNorm.length) {
        const isFinalWord = end < finalRaw.length;
        if (isFinalWord) {
          end += 1;
          continue;
        }
        const isLast = end === allNorm.length - 1;
        if (isLast) break;
        const sameAsPrevious = end < previousNorm.length && previousNorm[end] === allNorm[end];
        const wasLastPreviously = end === previousNorm.length - 1;
        if (!sameAsPrevious && !wasLastPreviously) break;
        end += 1;
      }

      if (end > start) {
        passed = allNorm.slice(0, end);
      } else if (allNorm.length >= start) {
        passed = allNorm.slice(0, start);
      }
      latestRaw = allRaw;
      latestNorm = allNorm;
      previousNorm = allNorm;

      if (end > start) emitWords(allRaw.slice(start, end));
      if (end < allNorm.length) scheduleQuiet();
      else clearQuiet();
      notifyPending();
    };
    recognition.onerror = (event) => {
      if (current !== recognition) return;
      log('onerror ' + event.error);
      record(session, 'error', { error: event.error });
      flushPending();
      if (stopped || fatal || current !== recognition) return;
      if (event.error === 'no-speech') {
        waiting = true;
        errorReason = 'no-speech';
        handlers.onStatus?.('waiting');
        return;
      }
      waiting = false;
      errorReason = event.error;
      handlers.onError?.(event.error);
      if (stopped || fatal) return;
      if (FATAL.has(event.error)) {
        fatal = true;
        clearWatchdog();
        clearRestart();
        clearGrace();
        clearQuiet();
        handlers.onStatus?.('mic error: ' + event.error);
      } else {
        handlers.onStatus?.('mic error: ' + event.error);
      }
    };
    recognition.onend = () => {
      if (ended) return;
      ended = true;
      log('onend');
      record(session, 'end');
      if (current !== recognition) return;
      const wasClosing = closing;
      clearWatchdog();
      clearGrace();
      clearQuiet();
      closing = false;
      current = null;
      flushPending();
      if (stopped || fatal) return;
      if (wasClosing) {
        scheduleRestart('session ended', 0);
        return;
      }
      if (errorReason) {
        const delay = retryDelay;
        retryDelay = Math.min(MAX_RETRY_MS, retryDelay * 2);
        scheduleRestart('error: ' + errorReason, delay);
      } else {
        scheduleRestart('session ended', 0);
      }
    };

    current = recognition;
    try {
      recognition.start();
      armWatchdog();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log('start error: ' + message);
      record(session, 'error', { error: message });
      current = null;
      waiting = false;
      handlers.onError?.(message);
      if (stopped || fatal) return;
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
      clearGrace();
      const recognition = current;
      if (!recognition) return;
      flushCurrent?.();
      if (current !== recognition) return;
      current = null;
      try { recognition.stop(); } catch { /* ignore */ }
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
