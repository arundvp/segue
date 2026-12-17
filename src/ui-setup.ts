import { byId } from './ui-dom.ts';
import { parsePoints, setupSummary } from './ui-format.ts';
import type { PointInput } from './ledger.ts';

interface Row { id: string; text: string; must: boolean; }

const STAR_ICON = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/></svg>';

const MICROPHONE_UNAVAILABLE = 'Microphone unavailable. Use desktop Chrome.';

export function microphoneErrorMessage(error: unknown): string {
  const name = typeof error === 'object' && error !== null && 'name' in error
    ? String((error as { name?: unknown }).name ?? '')
    : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Microphone blocked. Click the icon left of the address bar, allow the microphone, then reload.';
  }
  if (name === 'NotFoundError') return 'No microphone found. Plug one in, then reload.';
  if (name === 'NotReadableError') return 'Microphone is in use by another app. Close it, then reload.';
  return MICROPHONE_UNAVAILABLE;
}

export interface SetupCallbacks {
  onStart(points: PointInput[], targetSec: number): void;
  onDemo(): void;
}

export interface SetupController {
  startMeter(): void;
  stopMeter(): void;
}

export function mountSetup(callbacks: SetupCallbacks): SetupController {
  const list = byId('script-list');
  const summary = byId('script-summary');
  const minutesInput = byId<HTMLInputElement>('minutes');
  const error = byId('error');
  const micStatus = byId('mic-status');
  const meter = byId('mic-meter');
  const bars = Array.from(meter.querySelectorAll('span'));
  let rows: Row[] = [];
  let nextId = 1;
  let stream: MediaStream | null = null;
  let audio: AudioContext | null = null;
  let frame = 0;
  let meterToken = 0;
  let micReady = false;
  let micMessage = '';

  const makeRow = (text = '', must = false): Row => ({ id: 'r' + nextId++, text, must });
  const currentPoints = (): PointInput[] =>
    rows.map((row, index) => ({ id: 'p' + (index + 1), text: row.text.trim(), must: row.must }))
      .filter((point) => point.text !== '');
  const updateSummary = (): void => { summary.textContent = setupSummary(currentPoints()); };

  const bindRow = (row: Row): HTMLElement => {
    const element = document.createElement('div');
    element.className = 'point-row';
    element.dataset.id = row.id;
    const star = document.createElement('button');
    star.type = 'button';
    star.className = 'star-btn';
    star.setAttribute('aria-label', 'Mark point as must-say');
    star.setAttribute('aria-pressed', String(row.must));
    star.innerHTML = STAR_ICON;
    star.addEventListener('click', () => {
      row.must = !row.must;
      star.setAttribute('aria-pressed', String(row.must));
      updateSummary();
    });
    const text = document.createElement('textarea');
    text.className = 'point-text';
    text.rows = 1;
    text.placeholder = 'Point ' + (rows.indexOf(row) + 1);
    text.value = row.text;
    text.addEventListener('input', () => { row.text = text.value; updateSummary(); });
    element.append(star, text);
    return element;
  };

  const render = (): void => {
    if (rows.length === 0) rows.push(makeRow());
    list.replaceChildren(...rows.map((row) => bindRow(row)));
    updateSummary();
  };

  list.addEventListener('paste', (event) => {
    const target = event.target as HTMLElement | null;
    const rowElement = target?.closest('.point-row') as HTMLElement | null;
    const row = rows.find((candidate) => candidate.id === rowElement?.dataset.id);
    if (!row || !event.clipboardData) return;
    const pasted = event.clipboardData.getData('text/plain');
    if (!pasted.includes('\n')) {
      if (row.text.trim() === '' && pasted.trim().startsWith('*')) {
        event.preventDefault();
        row.text = pasted.trim().slice(1).trim();
        row.must = true;
        render();
      }
      return;
    }
    event.preventDefault();
    const parsed = parsePoints(pasted);
    if (parsed.length === 0) return;
    const index = rows.indexOf(row);
    const replacement = parsed.map((point) => makeRow(point.text, point.must));
    if (row.text.trim() === '') rows.splice(index, 1, ...replacement);
    else rows.splice(index + 1, 0, ...replacement);
    render();
  });

  byId('add-point').addEventListener('click', () => {
    rows.push(makeRow());
    render();
    const inputs = list.querySelectorAll('textarea');
    inputs[inputs.length - 1]?.focus();
  });

  const stopMeter = (): void => {
    meterToken += 1;
    micReady = false;
    micMessage = '';
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    if (audio) void audio.close();
    audio = null;
    bars.forEach((bar) => { bar.style.transform = 'scaleY(0.12)'; });
  };

  const startMeter = (): void => {
    if (stream) {
      micReady = true;
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      micReady = false;
      micMessage = microphoneErrorMessage(null);
      micStatus.textContent = micMessage;
      return;
    }
    micReady = false;
    micMessage = '';
    micStatus.textContent = 'Checking microphone…';
    const token = ++meterToken;
    navigator.mediaDevices.getUserMedia({ audio: true }).then((media) => {
      if (token !== meterToken) {
        media.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = media;
      micReady = true;
      micMessage = '';
      if (error.textContent === MICROPHONE_UNAVAILABLE) error.textContent = '';
      const AudioCtor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) {
        micStatus.textContent = 'Microphone ready';
        return;
      }
      audio = new AudioCtor();
      const source = audio.createMediaStreamSource(media);
      const analyser = audio.createAnalyser();
      analyser.fftSize = 64;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      micStatus.textContent = 'Microphone ready';
      const draw = (): void => {
        analyser.getByteFrequencyData(data);
        bars.forEach((bar, index) => {
          const value = (data[index * 2] ?? 0) / 255;
          bar.style.transform = 'scaleY(' + Math.max(0.12, Math.min(1, value * 1.4)).toFixed(2) + ')';
        });
        frame = requestAnimationFrame(draw);
      };
      draw();
    }).catch((error: unknown) => {
      if (token !== meterToken) return;
      micReady = false;
      micMessage = microphoneErrorMessage(error);
      micStatus.textContent = micMessage;
    });
  };

  byId('start').addEventListener('click', () => {
    error.textContent = '';
    const points = currentPoints();
    const minutes = Number(minutesInput.value);
    if (points.length === 0 || !Number.isFinite(minutes) || minutes <= 0) {
      error.textContent = 'Add at least one point and a length in minutes.';
      return;
    }
    if (!micReady) {
      error.textContent = micMessage || MICROPHONE_UNAVAILABLE;
      return;
    }
    callbacks.onStart(points, Math.round(minutes * 60));
  });
  byId('demo').addEventListener('click', () => { error.textContent = ''; callbacks.onDemo(); });
  minutesInput.addEventListener('input', () => { error.textContent = ''; });
  render();
  return { startMeter, stopMeter };
}
