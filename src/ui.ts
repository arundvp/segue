import { Session } from './session.ts';
import type { SessionState } from './view.ts';
import { startMic, type Mic } from './sources/mic.ts';
import { startWhisper, type Whisper } from './sources/whisper.ts';
import { startStream, type Stream } from './sources/stream.ts';
import type { PointInput } from './ledger.ts';

const byId = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error('missing element #' + id);
  }
  return element as T;
};

export function formatClock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  return String(minutes).padStart(2, '0') + ':' + String(rest).padStart(2, '0');
}

export function parsePoints(text: string): PointInput[] {
  const points: PointInput[] = [];
  for (const raw of text.split('\n')) {
    let line = raw.trim();
    if (line === '') {
      continue;
    }
    const must = line.startsWith('*');
    if (must) {
      line = line.slice(1).trim();
    }
    if (line !== '') {
      points.push({ id: 'p' + (points.length + 1), text: line, must });
    }
  }
  return points;
}

export function startUi(): void {
  const clock = byId('clock'); const micStatusEl = byId('mic'); const status = byId('status');
  const served = byId('served'); const error = byId('error'); const live = byId('live');
  const form = byId<HTMLFormElement>('setup');
  const pointsInput = byId<HTMLTextAreaElement>('points');
  const minutesInput = byId<HTMLInputElement>('minutes');
  const spokenZone = byId('spoken'); const missedZone = byId('missed');
  const bridgeZone = byId('bridge'); const frozenZone = byId('frozen');
  const plannedZone = byId('planned');
  const eventsZone = byId('events');
  const chipsZone = byId('chips');

  let session: Session | null = null;
  let mic: Mic | Whisper | Stream | null = null;
  let timer: number | null = null;
  let speechError = '';
  let micStatus = '';
  let quiet = 0;
  let finished = false;

  const fill = (zone: HTMLElement, lines: string[]): void => {
    zone.replaceChildren(...lines.map((text) => { const p = document.createElement('p'); p.textContent = text; return p; }));
  };

  const renderChips = (state: SessionState): void => {
    chipsZone.replaceChildren(
      ...state.chips.map((chip) => {
        const element = document.createElement('span');
        element.className = 'chip';
        element.textContent = chip.id + ' · ' + chip.state;
        element.title = chip.text;
        return element;
      }),
    );
  };

  const render = (): void => {
    if (!session) {
      return;
    }
    const state = session.state;
    micStatusEl.textContent = micStatus;
    const remaining = state.ledger.targetSec - state.ledger.elapsedSec;
    const done = state.ledger.points.length > 0 && state.ledger.points.every((point) => point.status !== 'pending');
    clock.textContent = formatClock(remaining);
    const label = done ? 'ALL POINTS COVERED' : state.ledger.state;
    const notes = [state.rewriting ? 'rewriting' : '', state.caughtUpMs !== null ? 'caught up in ' + state.caughtUpMs + ' ms' : '', state.keptReason].filter(Boolean);
    status.textContent = (remaining <= 0 ? 'TIME UP · ' : '') + label + (notes.length ? ' · ' + notes.join(' · ') : '');
    served.textContent = state.model ? state.model + ' · ' + state.rewriteMs + ' ms' : '';
    error.textContent = speechError || state.error || (quiet >= 6
      ? 'No speech detected yet. Check Chrome’s microphone permission and selected input.'
      : '');
    fill(spokenZone, state.transcript);
    fill(missedZone, state.missed);
    fill(bridgeZone, state.bridge ? [state.bridge] : []);
    fill(frozenZone, state.frozen);
    fill(plannedZone, done && state.planned.length === 0 ? ['All points covered.'] : state.planned.map((line) => line.id + ' · ' + line.text + (line.shortened ? ' · shortened' : '')));
    fill(eventsZone, state.events);
    renderChips(state);
  };

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.textContent = '';
    speechError = '';
    micStatus = '';
    quiet = 0;
    finished = false;
    const points = parsePoints(pointsInput.value);
    const minutes = Number(minutesInput.value);
    if (points.length === 0 || !Number.isFinite(minutes) || minutes <= 0) {
      error.textContent = 'Add at least one point and a target length in minutes.';
      return;
    }
    const active = new Session(points, Math.round(minutes * 60));
    session = active;
    form.hidden = true;
    live.hidden = false;
    render();

    const onWords = (words: string[]): void => {
      if (session !== active || finished || words.length === 0) return;
      quiet = 0;
      speechError = '';
      active.hear(words);
      render();
    };
    const onError = (message: string): void => {
      if (session !== active || finished) return;
      speechError = 'Speech input: ' + message;
      render();
    };
    const onFinalSentence = (text: string): void => { if (session === active && !finished) { active.addFinalSentence(text); render(); } };
    const onStatus = (status: string): void => { if (session === active && !finished) { micStatus = status; render(); } };
    try {
      const response = await fetch('/config');
      if (!response.ok) throw new Error('Configuration request failed (' + response.status + ')');
      const config = (await response.json()) as { speechSource?: string; speechLang?: string };
      if (session !== active) return;
      const source = config.speechSource === 'whisper'
        ? await startWhisper({ onWords, onError })
        : config.speechSource === 'local'
          ? await startStream({ onWords, onError })
          : startMic({ onWords, onError, onFinalSentence, onStatus }, undefined, config.speechLang || 'en-IN');
      if (session !== active) {
        source.stop();
        return;
      }
      mic = source;
    } catch (thrown) {
      onError(thrown instanceof Error ? thrown.message : String(thrown));
    }
    if (session !== active) return;
    timer = window.setInterval(() => {
      if (finished) {
        render();
        return;
      }
      active.tick(1);
      const state = active.state;
      const remaining = state.ledger.targetSec - state.ledger.elapsedSec;
      if (remaining <= 0) {
        finished = true;
        mic?.stop();
        mic = null;
        active.stop();
        render();
        return;
      }
      if (state.transcript.length === 0 && !state.partial) quiet += 1;
      render();
    }, 1000);
  });

  byId('cut').addEventListener('click', () => { if (!session || finished) return; session.cutTarget(60); render(); });

  byId('stop').addEventListener('click', () => {
    mic?.stop();
    mic = null;
    if (timer !== null) {
      window.clearInterval(timer);
      timer = null;
    }
    session?.stop();
    session = null;
    live.hidden = true;
    form.hidden = false;
    clock.textContent = '--:--';
    status.textContent = 'idle';
    served.textContent = '';
    micStatus = '';
    micStatusEl.textContent = '';
    error.textContent = '';
    finished = false;
    [spokenZone, missedZone, bridgeZone, frozenZone, plannedZone, eventsZone].forEach((zone) => fill(zone, []));
    chipsZone.replaceChildren();
  });
}
