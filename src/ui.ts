import { Session } from './session.ts';
import type { SessionState } from './view.ts';
import { startMic, type Mic } from './sources/mic.ts';
import { startWhisper, type Whisper } from './sources/whisper.ts';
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
  const clock = byId('clock');
  const status = byId('status');
  const served = byId('served');
  const error = byId('error');
  const live = byId('live');
  const form = byId<HTMLFormElement>('setup');
  const pointsInput = byId<HTMLTextAreaElement>('points');
  const minutesInput = byId<HTMLInputElement>('minutes');
  const spokenZone = byId('spoken');
  const missedZone = byId('missed');
  const frozenZone = byId('frozen');
  const plannedZone = byId('planned');
  const chipsZone = byId('chips');

  let session: Session | null = null;
  let mic: Mic | Whisper | null = null;
  let timer: number | null = null;

  const fill = (zone: HTMLElement, lines: string[]): void => {
    zone.replaceChildren(
      ...lines.map((text) => {
        const paragraph = document.createElement('p');
        paragraph.textContent = text;
        return paragraph;
      }),
    );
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
    const remaining = state.ledger.targetSec - state.ledger.elapsedSec;
    clock.textContent = formatClock(remaining);
    status.textContent =
      (remaining <= 0 ? 'TIME UP · ' : '') +
      state.ledger.state +
      (state.rewriting ? ' · rewriting' : '');
    served.textContent = state.model
      ? state.model + ' · ' + state.rewriteMs + ' ms' + (state.keptReason ? ' · ' + state.keptReason : '')
      : '';
    error.textContent = state.error;
    fill(spokenZone, state.ledger.spoken);
    fill(missedZone, state.missed.length > 0 ? [state.missed.join(' ')] : []);
    fill(frozenZone, state.bridge ? [state.bridge, ...state.frozen] : state.frozen);
    fill(plannedZone, state.planned.map((line) => line.id + ' · ' + line.text));
    renderChips(state);
  };

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.textContent = '';
    const points = parsePoints(pointsInput.value);
    const minutes = Number(minutesInput.value);
    if (points.length === 0 || !Number.isFinite(minutes) || minutes <= 0) {
      error.textContent = 'Add at least one point and a target length in minutes.';
      return;
    }
    session = new Session(points, Math.round(minutes * 60));
    form.hidden = true;
    live.hidden = false;
    render();

    const onWords = (words: string[]): void => {
      session?.hear(words);
      render();
    };
    try {
      const config = (await fetch('/config').then((res) => res.json())) as {
        speechSource?: string;
      };
      mic =
        config.speechSource === 'whisper'
          ? await startWhisper({ onWords, onError: (message) => (error.textContent = 'transcription: ' + message) })
          : startMic({ onWords, onError: (message) => (error.textContent = 'speech recognition: ' + message) });
    } catch (thrown) {
      error.textContent = thrown instanceof Error ? thrown.message : String(thrown);
    }

    timer = window.setInterval(() => {
      session?.tick(1);
      render();
    }, 1000);
  });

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
    fill(spokenZone, []);
    fill(missedZone, []);
    fill(frozenZone, []);
    fill(plannedZone, []);
    chipsZone.replaceChildren();
  });
}
