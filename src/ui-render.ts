import { byId, setText } from './ui-dom.ts';
import {
  allPointsCovered, clockSummary, droppedItems, finishHeadline, finishMetrics, finishedSummary,
  formatClock, formatMinutesSeconds, heardJustNow, lastSpokenLine, listeningPill, mustSayItems,
  progressPercent, sortActivity, type ActivityEntry,
} from './ui-format.ts';
import type { ReadingLine, SessionState } from './view.ts';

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

const READING_GAP_PX = 24;
const READING_ADVANCE_MS = 350;
const READING_TEXT_FADE_MS = 200;

interface ReadingParts {
  tag: HTMLElement;
  wrap: HTMLElement;
  text: HTMLElement | null;
  previousText: HTMLElement | null;
  textTimer: ReturnType<typeof setTimeout> | null;
}

interface ReadingAnimation {
  leaving: HTMLElement[];
  timer: ReturnType<typeof setTimeout> | null;
}

const readingParts = new WeakMap<HTMLElement, ReadingParts>();
const readingAnimations = new WeakMap<HTMLElement, ReadingAnimation>();

export interface ReadingRenderOptions {
  track?: HTMLElement;
  doc?: Document;
  reducedMotion?: boolean;
}

export function reuseReadingElements<T>(
  existing: Map<string, T>,
  lines: ReadingLine[],
  create: (id: string) => T,
): Map<string, T> {
  const next = new Map<string, T>();
  for (const line of lines) next.set(line.id, existing.get(line.id) ?? create(line.id));
  return next;
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function createReadingLineElement(doc: Document): HTMLElement {
  const line = doc.createElement('article');
  line.className = 'reading-line';

  const marker = doc.createElement('div');
  marker.className = 'reading-marker';
  marker.setAttribute('aria-hidden', 'true');
  const label = doc.createElement('span');
  label.className = 'reading-marker-label';
  label.textContent = 'Now';
  const bar = doc.createElement('span');
  bar.className = 'reading-marker-bar';
  marker.append(label, bar);

  const body = doc.createElement('div');
  body.className = 'reading-body';
  const meta = doc.createElement('div');
  meta.className = 'reading-meta';
  const tag = doc.createElement('span');
  tag.className = 'reading-tag';
  tag.hidden = true;
  meta.append(tag);

  const wrap = doc.createElement('div');
  wrap.className = 'reading-text-wrap';
  body.append(meta, wrap);
  line.append(marker, body);
  readingParts.set(line, { tag, wrap, text: null, previousText: null, textTimer: null });
  return line;
}

function finalizeReadingText(parts: ReadingParts): void {
  if (parts.textTimer !== null) {
    clearTimeout(parts.textTimer);
    parts.textTimer = null;
  }
  if (parts.previousText) {
    parts.previousText.remove();
    parts.previousText = null;
  }
  if (parts.text) parts.text.classList.remove('is-entering', 'is-visible');
}

function setReadingText(parts: ReadingParts, text: string, reducedMotion: boolean, doc: Document): void {
  if (parts.text && parts.text.textContent === text) return;
  finalizeReadingText(parts);
  if (!parts.text) {
    const paragraph = doc.createElement('p');
    paragraph.className = 'reading-text';
    paragraph.textContent = text;
    parts.wrap.append(paragraph);
    parts.text = paragraph;
    return;
  }
  if (reducedMotion) {
    parts.text.textContent = text;
    return;
  }
  const previous = parts.text;
  const next = doc.createElement('p');
  next.className = 'reading-text is-entering';
  next.textContent = text;
  parts.wrap.append(next);
  previous.classList.add('is-leaving');
  parts.previousText = previous;
  parts.text = next;
  void next.offsetHeight;
  next.classList.add('is-visible');
  parts.textTimer = setTimeout(() => finalizeReadingText(parts), READING_TEXT_FADE_MS);
}

function updateReadingLineElement(
  element: HTMLElement,
  line: ReadingLine,
  doc: Document,
  reducedMotion: boolean,
): void {
  element.dataset.lineId = line.id;
  element.dataset.state = line.state;
  const parts = readingParts.get(element);
  if (!parts) return;
  if (line.shortened && line.originalWords !== undefined && line.currentWords !== undefined) {
    parts.tag.hidden = false;
    parts.tag.textContent = 'Shortened to fit · ' + line.originalWords + ' words to ' + line.currentWords;
  } else {
    parts.tag.hidden = true;
    parts.tag.textContent = '';
  }
  setReadingText(parts, line.text, reducedMotion, doc);
}

function finishReadingAdvance(track: HTMLElement, animation: ReadingAnimation): void {
  if (animation.timer !== null) {
    clearTimeout(animation.timer);
    animation.timer = null;
  }
  for (const element of animation.leaving) element.remove();
  animation.leaving = [];
  track.style.transition = 'none';
  track.style.transform = 'translateY(0)';
  void track.offsetHeight;
  track.style.transition = '';
}

export function renderReadingColumn(lines: ReadingLine[], options: ReadingRenderOptions = {}): void {
  const track = options.track ?? byId<HTMLElement>('reading-track');
  const doc = options.doc ?? document;
  const reducedMotion = options.reducedMotion ?? prefersReducedMotion();
  const active = readingAnimations.get(track);
  const previousCurrentId = track.dataset.currentId ?? '';
  const newCurrentId = lines[0]?.id ?? '';
  const continuing = active !== undefined && active.leaving.length > 0 && previousCurrentId === newCurrentId;
  if (active && active.leaving.length > 0 && !continuing) finishReadingAdvance(track, active);
  const preservedLeaving = continuing ? active.leaving : [];

  const allExisting = Array.from(track.children) as HTMLElement[];
  const existing = allExisting.filter((element) => !preservedLeaving.includes(element));
  const desiredIds = new Set(lines.map((line) => line.id));
  const existingDesired = new Map<string, HTMLElement>();
  for (const element of existing) {
    const id = element.dataset.lineId;
    if (id && desiredIds.has(id)) existingDesired.set(id, element);
  }
  const nodes = reuseReadingElements(existingDesired, lines, () => createReadingLineElement(doc));
  const firstDesiredExisting = existing.find((element) => desiredIds.has(element.dataset.lineId ?? ''));
  const leavingAll = existing.filter((element) => !desiredIds.has(element.dataset.lineId ?? ''));
  const leavingTop = firstDesiredExisting
    ? leavingAll.filter((element) => existing.indexOf(element) < existing.indexOf(firstDesiredExisting))
    : leavingAll;
  const otherLeaving = leavingAll.filter((element) => !leavingTop.includes(element));
  for (const element of otherLeaving) element.remove();

  const animate = !continuing &&
    !reducedMotion &&
    previousCurrentId !== '' &&
    previousCurrentId !== newCurrentId &&
    leavingTop.length > 0;
  if (!animate) for (const element of leavingTop) element.remove();

  const ordered = lines.map((line) => nodes.get(line.id)!);
  if (continuing) {
    const expected = [...preservedLeaving, ...ordered];
    const unchanged = track.children.length === expected.length &&
      expected.every((element, index) => track.children[index] === element);
    if (!unchanged) {
      for (const element of ordered) track.append(element);
    }
  } else {
    track.replaceChildren(...(animate ? leavingTop : []), ...ordered);
  }
  for (const line of lines) updateReadingLineElement(nodes.get(line.id)!, line, doc, reducedMotion);
  track.dataset.currentId = newCurrentId;
  if (!animate) return;

  const leaveHeight = leavingTop.reduce((total, element) => total + element.offsetHeight, 0) +
    READING_GAP_PX * (ordered.length > 0 ? leavingTop.length : Math.max(0, leavingTop.length - 1));
  if (leaveHeight <= 0) {
    for (const element of leavingTop) element.remove();
    return;
  }
  for (const element of leavingTop) element.classList.add('is-leaving');
  track.style.transition = 'none';
  track.style.transform = 'translateY(0)';
  void track.offsetHeight;
  track.style.transition = 'transform ' + READING_ADVANCE_MS + 'ms ease-out';
  track.style.transform = 'translateY(-' + leaveHeight + 'px)';
  const animation: ReadingAnimation = { leaving: leavingTop, timer: null };
  animation.timer = setTimeout(() => finishReadingAdvance(track, animation), READING_ADVANCE_MS);
  readingAnimations.set(track, animation);
}

function mustIcon(state: string): string {
  if (state === 'said') return CHECK_ICON;
  if (state === 'scheduled') return CLOCK_ICON;
  return ALERT_ICON;
}

function renderDropped(state: SessionState): number {
  const list = byId('dropped-list');
  const items = droppedItems(state);
  if (items.length === 0) {
    list.replaceChildren();
    return 0;
  }
  list.replaceChildren(...items.map((item) => {
    const row = document.createElement('div');
    row.className = 'dropped-item';
    row.dataset.id = item.id;
    const number = document.createElement('div');
    number.className = 'dropped-number';
    number.textContent = 'Point ' + item.number;
    const text = document.createElement('div');
    text.className = 'dropped-line';
    text.textContent = item.text;
    text.title = item.fullText;
    const note = document.createElement('div');
    note.className = 'dropped-note';
    note.textContent = item.note;
    row.append(number, text, note);
    return row;
  }));
  return items.length;
}

function renderMustSay(model: LiveRenderModel): number {
  const list = byId('must-list');
  const items = mustSayItems(model.state, model.saidAt);
  if (items.length === 0) {
    list.replaceChildren();
    return 0;
  }
  list.replaceChildren(...items.map((item) => {
    const row = document.createElement('div');
    row.className = 'must-item';
    row.dataset.state = item.state;
    row.title = item.fullText;
    const icon = document.createElement('span');
    icon.className = 'must-icon';
    icon.innerHTML = mustIcon(item.state);
    const body = document.createElement('div');
    body.className = 'must-body';
    const text = document.createElement('div');
    text.className = 'must-text';
    text.title = item.fullText;
    text.textContent = 'Point ' + item.number + ' · ' + item.text;
    const label = document.createElement('div');
    label.className = 'must-label';
    label.textContent = item.label;
    body.append(text, label);
    row.append(icon, body);
    return row;
  }));
  return items.length;
}

function renderActivity(model: LiveRenderModel): number {
  const list = byId('activity-list');
  const entries = sortActivity(model.activity);
  if (entries.length === 0) {
    list.replaceChildren();
    return 0;
  }
  list.replaceChildren(...entries.map((entry) => {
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
  return entries.length;
}

function renderFinish(state: SessionState): void {
  setText('finish-headline', finishHeadline(state));
  const metrics = finishMetrics(state);
  const rows = ['Points said: ' + metrics.pointsSaid + ' of ' + metrics.pointsTotal];
  if (metrics.mustTotal > 0) {
    rows.push('Must-say points said: ' + metrics.mustSaid + ' of ' + metrics.mustTotal);
  }
  rows.push('Bridges written: ' + metrics.bridgesWritten);
  rows.push('Lines shortened: ' + metrics.linesShortened + ' · Lines dropped: ' + metrics.linesDropped);
  const stats = byId('finish-stats');
  stats.replaceChildren(...rows.map((text) => {
    const row = document.createElement('div');
    row.className = 'finish-stat';
    row.textContent = text;
    return row;
  }));
  const missed = byId('finish-missed');
  missed.hidden = metrics.missedMustSay.length === 0;
  missed.textContent = metrics.missedMustSay.length > 0
    ? 'Missed must-say: ' + metrics.missedMustSay.join(' · ')
    : '';
}

export function renderLive(model: LiveRenderModel): void {
  const { state } = model;
  const remaining = Math.max(0, state.ledger.targetSec - state.ledger.elapsedSec);
  const ended = model.finished || allPointsCovered(state);
  setText('clock', ended ? formatClock(state.ledger.elapsedSec) : formatClock(remaining));
  setText('clock-sub', ended
    ? 'time used · of ' + formatMinutesSeconds(state.ledger.targetSec)
    : clockSummary(state, model.previousTargetSec));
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

  const bridge = ended ? '' : state.bridge.trim();
  const lastSpoken = ended ? '' : lastSpokenLine(state);
  byId('top-band').hidden = ended;
  setText('last-spoken', lastSpoken);
  byId('last-spoken').hidden = bridge !== '' || lastSpoken === '';
  byId('bridge-card').hidden = bridge === '';
  setText('bridge-text', bridge);

  const readingLines = ended ? [] : state.readingLines;
  renderReadingColumn(readingLines, { reducedMotion: ended ? true : undefined });
  byId('reading-viewport').hidden = ended || readingLines.length === 0;
  byId('finish-card').hidden = !ended;
  if (ended) renderFinish(state);
  byId('dropped-card').hidden = renderDropped(state) === 0;
  byId('must-card').hidden = renderMustSay(model) === 0;
  byId('activity-card').hidden = renderActivity(model) === 0;
  const heard = heardJustNow(state);
  setText('heard-now', heard);
  byId('heard-card').hidden = heard === '';
}
