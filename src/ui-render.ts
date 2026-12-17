import { byId, setText } from './ui-dom.ts';
import {
  allPointsCovered, clockSummary, comingUp, currentLine, dropNote, finishedSummary, formatClock,
  heardJustNow, lastSpokenLine, listeningPill, mustSayItems, nextLine, progressPercent,
  type ActivityEntry,
} from './ui-format.ts';
import type { SessionState } from './view.ts';

export interface LiveRenderModel {
  state: SessionState;
  saidAt: Map<string, number>;
  activity: ActivityEntry[];
  micStatus: string;
  finished: boolean;
  errorText: string;
  previousTargetSec?: number | null;
}

const CHECK_ICON = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="m8.5 12.5 2.5 2.5 4.5-5"/></svg>';
const CLOCK_ICON = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>';
const ALERT_ICON = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4.5 21 19H3z"/><path d="M12 9.5v4M12 16.5h.01"/></svg>';

function mustIcon(state: string): string {
  if (state === 'said') return CHECK_ICON;
  if (state === 'scheduled') return CLOCK_ICON;
  return ALERT_ICON;
}

function emptyNote(text: string): HTMLElement {
  const note = document.createElement('p');
  note.className = 'empty-note';
  note.textContent = text;
  return note;
}

function renderComing(state: SessionState): void {
  const list = byId('coming-list');
  const items = comingUp(state);
  if (items.length === 0) {
    const done = state.ledger.points.length > 0 && state.ledger.points.every((point) => point.status !== 'pending');
    list.replaceChildren(emptyNote(done ? 'All points covered.' : 'Nothing else planned.'));
    return;
  }
  const timeRemains = state.ledger.targetSec - state.ledger.elapsedSec > 0;
  list.replaceChildren(...items.map((item) => {
    const row = document.createElement('div');
    row.className = 'coming-item';
    row.dataset.kind = item.kind;
    if (item.kind === 'shortened') {
      const meta = document.createElement('div');
      meta.className = 'coming-meta';
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = 'Shortened to fit';
      const counts = document.createElement('span');
      counts.className = 'counts';
      counts.textContent = item.originalWords + ' words to ' + item.currentWords;
      meta.append(tag, counts);
      const text = document.createElement('span');
      text.className = 'coming-text';
      text.textContent = item.text;
      row.append(meta, text);
    } else if (item.kind === 'dropped') {
      const text = document.createElement('span');
      text.className = 'dropped-text';
      text.textContent = item.text;
      const note = document.createElement('span');
      note.className = 'dropped-note';
      note.textContent = dropNote(item.dropReason, timeRemains);
      row.append(text, note);
    } else {
      const text = document.createElement('span');
      text.className = 'coming-text';
      text.textContent = item.text;
      row.append(text);
    }
    return row;
  }));
}

function renderMustSay(model: LiveRenderModel): void {
  const list = byId('must-list');
  const items = mustSayItems(model.state, model.saidAt);
  if (items.length === 0) {
    list.replaceChildren(emptyNote('No must-say points.'));
    return;
  }
  list.replaceChildren(...items.map((item) => {
    const row = document.createElement('div');
    row.className = 'must-item';
    row.dataset.state = item.state;
    const icon = document.createElement('span');
    icon.className = 'must-icon';
    icon.innerHTML = mustIcon(item.state);
    const body = document.createElement('div');
    body.className = 'must-body';
    const text = document.createElement('div');
    text.className = 'must-text';
    text.textContent = 'Point ' + item.number + ' · ' + item.text;
    const label = document.createElement('div');
    label.className = 'must-label';
    label.textContent = item.label;
    body.append(text, label);
    row.append(icon, body);
    return row;
  }));
}

function renderActivity(model: LiveRenderModel): void {
  const list = byId('activity-list');
  if (model.activity.length === 0) {
    list.replaceChildren(emptyNote('Nothing yet.'));
    return;
  }
  list.replaceChildren(...model.activity.map((entry) => {
    const row = document.createElement('div');
    row.className = 'activity-item';
    const time = document.createElement('span');
    time.className = 'activity-time';
    time.textContent = entry.time;
    const text = document.createElement('span');
    text.className = 'activity-text';
    text.textContent = entry.text;
    row.append(time, text);
    return row;
  }));
}

export function renderLive(model: LiveRenderModel): void {
  const { state } = model;
  const remaining = Math.max(0, state.ledger.targetSec - state.ledger.elapsedSec);
  const ended = model.finished || allPointsCovered(state);
  setText('clock', formatClock(remaining));
  setText('clock-sub', clockSummary(state, model.previousTargetSec));
  byId('clock-progress-bar').style.width = progressPercent(state) + '%';
  setText('listen-text', listeningPill(state, model.micStatus, ended));
  const pill = byId('listen-pill');
  pill.dataset.state = ended
    ? 'finished'
    : model.micStatus.includes('error')
      ? 'error'
      : model.micStatus.startsWith('restarting')
        ? 'reconnecting'
        : 'listening';
  byId('top-actions').hidden = ended;
  byId('finished-actions').hidden = !ended;
  setText('finished-summary', finishedSummary(state));
  byId<HTMLButtonElement>('cut').disabled = ended || remaining < 90;
  setText('error', model.errorText);
  setText('last-spoken', lastSpokenLine(state));
  const bridge = state.bridge.trim();
  byId('bridge-card').hidden = bridge === '';
  setText('bridge-text', bridge);
  setText('now-line', currentLine(state));
  setText('next-line', nextLine(state));
  renderComing(state);
  renderMustSay(model);
  renderActivity(model);
  setText('heard-now', heardJustNow(state));
}
