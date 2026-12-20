import { Session } from './session.ts';
import type { PointInput } from './ledger.ts';
import type { SessionState } from './view.ts';
import { micLogJson, startMic, type Mic } from './sources/mic.ts';
import { startWhisper, type Whisper } from './sources/whisper.ts';
import { startStream, type Stream } from './sources/stream.ts';
import { byId } from './ui-dom.ts';
import { allPointsCovered, completionActivity, convertEvent, currentLine, formatMinutesSeconds, liveBanner, plainActivity, sortActivity, type ActivityEntry } from './ui-format.ts';
import { renderLive } from './ui-render.ts';
import { DEMO_POINTS, DEMO_TARGET_SEC } from './ui-demo.ts';
import { apiFetch } from './api.ts';

export interface LiveController {
  start(points: PointInput[], targetSec: number, demo?: boolean): void;
}

const DEMO_LINES = DEMO_POINTS.map((point) => point.text.split(/\s+/).filter(Boolean));
type LiveActivityEntry = ActivityEntry & { rawBody?: string };

function plainSpeechError(message: string): string {
  if (message.includes('not-allowed') || message.includes('service-not-allowed')) {
    return 'Microphone permission was blocked. Allow it in Chrome and try again.';
  }
  return '';
}

export function mountLive(onStop: () => void): LiveController {
  let session: Session | null = null;
  let mic: Mic | Whisper | Stream | null = null;
  let timer: number | null = null;
  let speechError = '';
  let apiNotice = '';
  let micStatus = '';
  let quiet = 0;
  let heardAudio = false;
  let finished = false;
  let lastCutFrom: number | null = null;
  let startSpec: { points: PointInput[]; targetSec: number; demoMode: boolean } | null = null;
  let demoLine = 0;
  let demoWord = 0;
  let saidAt = new Map<string, number>();
  let activity: LiveActivityEntry[] = [];
  let eventCount = 0;
  let lastRawState = '';
  let lastKeptReason = '';
  let skipTimer: number | null = null;
  let pendingSkipIds: string[] = [];
  let pendingSkipElapsed = 0;
  let offTimer: number | null = null;
  let offElapsed = 0;
  let offLogged = false;

  const saveMicLog = byId<HTMLAnchorElement>('save-mic-log');
  const debugMicLog = typeof window !== 'undefined' && window.location.href.includes('debug=1');
  if (debugMicLog && saveMicLog) {
    saveMicLog.hidden = false;
    saveMicLog.addEventListener('click', (event) => {
      event.preventDefault();
      const blob = new Blob([micLogJson()], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'segue-mic-log.json';
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
    });
  }

  const addActivity = (text: string, elapsedSec: number): void => {
    activity = sortActivity([{ time: formatMinutesSeconds(elapsedSec), text }, ...activity]);
  };

  const trackActivity = (state: SessionState): void => {
    activity = activity.map((entry) => entry.rawBody
      ? { ...entry, text: plainActivity(entry.rawBody, state) }
      : entry);
    const rawState = state.ledger.state;
    if (lastRawState === '') {
      lastRawState = rawState;
      console.log('[segue] state ' + rawState);
    } else if (rawState !== lastRawState) {
      lastRawState = rawState;
      console.log('[segue] state ' + rawState);
      if (rawState === 'SKIPPED') {
        if (offTimer !== null) {
          window.clearTimeout(offTimer);
          offTimer = null;
        }
        const ids = state.ledger.points
          .filter((point) => point.dropReason === 'skip' || (point.must && state.missed.includes(point.text)))
          .map((point) => point.id);
        if (ids.length > 0) {
          pendingSkipIds = ids;
          pendingSkipElapsed = state.ledger.elapsedSec;
          if (skipTimer !== null) window.clearTimeout(skipTimer);
          skipTimer = window.setTimeout(() => {
            skipTimer = null;
            if (!session) return;
            const latest = session.state;
            const now = currentLine(latest);
            const stillSkipped = pendingSkipIds.some((id) => {
              const point = latest.ledger.points.find((candidate) => candidate.id === id);
              return point !== undefined && !point.credited && point.text !== now;
            });
            if (stillSkipped) {
              addActivity('You skipped ahead', pendingSkipElapsed);
              render();
            }
            pendingSkipIds = [];
          }, 3000);
        }
      } else if (rawState === 'OFF_SCRIPT') {
        offElapsed = state.ledger.elapsedSec;
        if (offTimer !== null) window.clearTimeout(offTimer);
        offTimer = window.setTimeout(() => {
          offTimer = null;
          if (!session) return;
          if (session.state.ledger.state !== 'OFF_SCRIPT') return;
          offLogged = true;
          addActivity('You went off script', offElapsed);
          render();
        }, 3000);
      } else if (rawState === 'ON_SCRIPT') {
        if (offTimer !== null) {
          window.clearTimeout(offTimer);
          offTimer = null;
        }
        if (offLogged) {
          addActivity('Back on script', state.ledger.elapsedSec);
          offLogged = false;
        }
      } else {
        if (offTimer !== null) {
          window.clearTimeout(offTimer);
          offTimer = null;
        }
      }
    }
    if (state.events.length > eventCount) {
      const fresh = state.events.slice(0, state.events.length - eventCount);
      eventCount = state.events.length;
      const entries = fresh.map((raw) => {
        console.log('[segue] event ' + raw);
        const match = /^\d\d:\d\d:\d\d\s*·\s*(.*)$/.exec(raw);
        return { ...convertEvent(raw, state), rawBody: match ? match[1] : raw };
      });
      activity = sortActivity([...entries, ...activity]);
    }
    if (state.keptReason && state.keptReason !== lastKeptReason) {
      console.log('[segue] ' + state.keptReason);
    }
    lastKeptReason = state.keptReason;
  };

  const currentError = (): string => {
    return liveBanner({ apiNotice, speechError, heardAudio, quietSec: quiet });
  };

  const render = (): void => {
    if (!session) return;
    let state = session.state;
    if (!finished) {
      const remaining = state.ledger.targetSec - state.ledger.elapsedSec;
      if (remaining <= 0 || allPointsCovered(state)) {
        finished = true;
        clearTimers();
        session.stop();
        if (remaining <= 0) {
          console.log('[segue] state TIME UP');
          addActivity('Time is up', state.ledger.elapsedSec);
        } else {
          console.log('[segue] state ALL POINTS COVERED');
          addActivity(completionActivity(state), state.ledger.elapsedSec);
        }
      }
    }
    state = session.state;
    for (const chip of state.chips) {
      if (chip.state === 'said' && !saidAt.has(chip.id)) saidAt.set(chip.id, state.ledger.elapsedSec);
    }
    trackActivity(state);
    renderLive({
      state, saidAt, activity, micStatus, finished,
      errorText: currentError(), previousTargetSec: lastCutFrom,
    });
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('segue-api-notice', (event) => {
      apiNotice = (event as CustomEvent<string>).detail ?? '';
      render();
    });
  }

  const clearTimers = (): void => {
    if (timer !== null) {
      window.clearInterval(timer);
      timer = null;
    }
    if (skipTimer !== null) {
      window.clearTimeout(skipTimer);
      skipTimer = null;
    }
    if (offTimer !== null) {
      window.clearTimeout(offTimer);
      offTimer = null;
    }
    pendingSkipIds = [];
    mic?.stop();
    mic = null;
  };

  const startSpeech = async (active: Session): Promise<void> => {
    const onWords = (words: string[]): void => {
      if (session !== active || finished || words.length === 0) return;
      heardAudio = true;
      quiet = 0;
      if (micStatus === 'waiting') micStatus = 'listening';
      speechError = '';
      active.hear(words);
      render();
    };
    const onError = (message: string): void => {
      if (session !== active || finished) return;
      if (message === 'no-speech') {
        speechError = '';
        micStatus = 'waiting';
        render();
        return;
      }
      speechError = plainSpeechError(message);
      render();
    };
    const onFinalSentence = (text: string): void => {
      if (session !== active || finished) return;
      heardAudio = true;
      quiet = 0;
      active.addFinalSentence(text);
      render();
    };
    const onPending = (words: string[]): void => {
      if (session !== active || finished) return;
      active.previewWords(words);
      render();
    };
    const onStatus = (status: string): void => {
      if (session !== active || finished) return;
      micStatus = status;
      if (status === 'waiting') speechError = '';
      render();
    };
    try {
      const response = await apiFetch('/config');
      if (!response.ok) throw new Error('settings request failed (' + response.status + ')');
      const config = (await response.json()) as { speechSource?: string; speechLang?: string };
      if (session !== active || finished) return;
      const source = config.speechSource === 'whisper'
        ? await startWhisper({ onWords, onError })
        : config.speechSource === 'local'
          ? await startStream({ onWords, onError })
          : startMic({ onWords, onPending, onError, onFinalSentence, onStatus }, undefined, config.speechLang || 'en-US');
      if (session !== active || finished) {
        source.stop();
        return;
      }
      mic = source;
    } catch (thrown) {
      if (session !== active || finished) return;
      speechError = plainSpeechError(thrown instanceof Error ? thrown.message : String(thrown));
      render();
    }
  };

  const demoTick = (active: Session): void => {
    active.tick(1);
    if (demoLine < DEMO_LINES.length) {
      const words = DEMO_LINES[demoLine];
      const batch = words.slice(demoWord, demoWord + 3);
      demoWord += batch.length;
      if (batch.length > 0) active.hear(batch);
      if (demoWord >= words.length) {
        active.addFinalSentence(words.join(' '));
        demoLine += 1;
        demoWord = 0;
      }
    }
    render();
  };

  const start = (points: PointInput[], targetSec: number, demoMode = false): void => {
    clearTimers();
    session?.stop();
    session = null;
    speechError = '';
    apiNotice = '';
    micStatus = '';
    quiet = 0;
    heardAudio = false;
    finished = false;
    offLogged = false;
    lastCutFrom = null;
    startSpec = { points, targetSec, demoMode };
    demoLine = 0;
    demoWord = 0;
    saidAt = new Map();
    activity = [];
    eventCount = 0;
    lastRawState = '';
    lastKeptReason = '';
    const active = demoMode ? new Session(DEMO_POINTS, DEMO_TARGET_SEC) : new Session(points, targetSec);
    session = active;
    byId('setup-screen').hidden = true;
    byId('site-head').hidden = true;
    byId('live-screen').hidden = false;
    document.body.classList.add('live-active');
    byId('error').textContent = '';
    byId('bridge-card').hidden = true;
    render();
    if (demoMode) {
      timer = window.setInterval(() => {
        if (session === active) demoTick(active);
      }, 1000);
      return;
    }
    timer = window.setInterval(() => {
      if (session !== active) return;
      if (finished) {
        render();
        return;
      }
      active.tick(1);
      if (!heardAudio) quiet += 1;
      render();
    }, 1000);
    void startSpeech(active);
  };

  byId('cut').addEventListener('click', () => {
    if (!session || finished) return;
    const before = session.state;
    const remaining = before.ledger.targetSec - before.ledger.elapsedSec;
    if (remaining < 90) return;
    const oldTarget = before.ledger.targetSec;
    session.cutTarget(60);
    const after = session.state;
    if (after.ledger.targetSec < oldTarget) {
      lastCutFrom = oldTarget;
      addActivity('Slot shortened to ' + formatMinutesSeconds(after.ledger.targetSec), after.ledger.elapsedSec);
      console.log('[segue] slot shortened to ' + after.ledger.targetSec + 's (was ' + oldTarget + 's)');
    }
    render();
  });

  const leaveLive = (): void => {
    clearTimers();
    session?.stop();
    session = null;
    finished = false;
    offLogged = false;
    lastCutFrom = null;
    startSpec = null;
    byId('live-screen').hidden = true;
    byId('setup-screen').hidden = false;
    byId('site-head').hidden = false;
    document.body.classList.remove('live-active');
    byId('error').textContent = '';
    apiNotice = '';
    byId('clock').textContent = '--:--';
    byId('clock-sub').textContent = '';
    byId('clock-progress-bar').style.width = '0%';
    onStop();
  };

  byId('stop').addEventListener('click', leaveLive);
  byId('edit-script').addEventListener('click', leaveLive);
  byId('run-again').addEventListener('click', () => {
    const spec = startSpec;
    if (spec) start(spec.points, spec.targetSec, spec.demoMode);
  });

  return { start };
}
