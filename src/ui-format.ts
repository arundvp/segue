import { countWords, type DropReason, type PointInput } from './ledger.ts';
import type { SessionState } from './view.ts';
import { projectedFinishSec, projectionFor } from './projection.ts';

export interface ActivityEntry {
  time: string;
  text: string;
}

function activitySeconds(time: string): number {
  const match = /^(\d+):(\d{2})$/.exec(time.trim());
  return match ? Number(match[1]) * 60 + Number(match[2]) : 0;
}

export function sortActivity<T extends ActivityEntry>(entries: T[]): T[] {
  return entries
    .map((entry, index) => ({ entry, index, seconds: activitySeconds(entry.time) }))
    .sort((a, b) => b.seconds - a.seconds || a.index - b.index)
    .map((item) => item.entry);
}

function secondsLabel(ms: number): string {
  return (Math.round(ms / 100) / 10).toFixed(1) + ' s';
}

export interface ComingUpItem {
  id: string;
  number: string;
  text: string;
  kind: 'normal' | 'shortened' | 'dropped';
  dropReason?: DropReason;
  originalWords?: number;
  currentWords?: number;
}

export interface MustSayItem {
  id: string;
  number: string;
  text: string;
  fullText: string;
  state: 'said' | 'scheduled' | 'at risk';
  label: string;
}

export interface FinishMetrics {
  elapsedSec: number;
  spareSec: number;
  pointsSaid: number;
  pointsTotal: number;
  mustSaid: number;
  mustTotal: number;
  bridgesWritten: number;
  linesShortened: number;
  linesDropped: number;
  missedMustSay: string[];
}

export function formatClock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  return String(minutes).padStart(2, '0') + ':' + String(rest).padStart(2, '0');
}

export function formatMinutesSeconds(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return Math.floor(whole / 60) + ':' + String(whole % 60).padStart(2, '0');
}

export function parsePoints(text: string): PointInput[] {
  const points: PointInput[] = [];
  for (const raw of text.split('\n')) {
    let line = raw.trim();
    if (line === '') continue;
    const must = line.startsWith('*');
    if (must) line = line.slice(1).trim();
    if (line !== '') points.push({ id: 'p' + (points.length + 1), text: line, must });
  }
  return points;
}

export function pointNumber(id: string): string {
  const match = /(\d+)/.exec(id);
  return match ? match[1] : id;
}

export function truncateWords(text: string, maxWords = 8): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return text;
  return words.slice(0, maxWords).join(' ') + '…';
}

export function setupSummary(points: PointInput[]): string {
  const must = points.filter((point) => point.must).length;
  const words = points.reduce((total, point) => total + countWords(point.text), 0);
  return points.length + ' points · ' + must + ' must-say · about ' + words + ' words';
}

export function progressPercent(state: SessionState): number {
  const { elapsedSec, targetSec } = state.ledger;
  if (targetSec <= 0) return 0;
  return Math.max(0, Math.min(100, (elapsedSec / targetSec) * 100));
}

export function clockSummary(state: SessionState, previousTargetSec?: number | null): string {
  const { elapsedSec, targetSec, paceWpm, points } = state.ledger;
  const remaining = Math.max(0, targetSec - elapsedSec);
  const pending = points.filter((point) => point.status === 'pending');
  const active = state.frozen[0]
    ? pending.find((point) => point.text === state.frozen[0] || state.originals.get(point.id) === state.frozen[0])
    : undefined;
  const projection = projectionFor(state.ledger, active?.id ?? pending[0]?.id);
  let status = 'right on pace';
  if (remaining <= 0) {
    status = 'time is up';
  } else if (projection.totalWords === 0) {
    status = 'all points covered';
  } else if (paceWpm > 0) {
    const projected = projectedFinishSec(state.ledger, projection.totalWords);
    const diff = Math.round(targetSec - projected);
    if (diff > 1) status = 'on pace to finish ' + diff + ' s early';
    else if (diff < -1) status = Math.abs(diff) + ' s behind';
  }
  const was = previousTargetSec !== undefined && previousTargetSec !== null && previousTargetSec !== targetSec
    ? ', was ' + formatMinutesSeconds(previousTargetSec)
    : '';
  return 'of ' + formatMinutesSeconds(targetSec) + was + ' · ' + status;
}

export function listeningPill(state: SessionState, micStatus: string, finished: boolean): string {
  if (finished) return 'Finished';
  if (micStatus === 'waiting') return 'Listening · waiting for you';
  let label = 'Listening';
  if (micStatus.includes('error')) label = 'Microphone error';
  else if (micStatus.startsWith('restarting')) label = 'Reconnecting microphone';
  if (label === 'Listening' && state.paused) return 'Listening · paused';
  return label + ' · ' + Math.round(state.ledger.paceWpm) + ' words a minute';
}

export function liveBanner(input: {
  apiNotice: string;
  speechError: string;
  heardAudio: boolean;
  quietSec: number;
}): string {
  if (input.apiNotice) return input.apiNotice;
  if (input.speechError) return input.speechError;
  if (!input.heardAudio && input.quietSec >= 30) {
    return 'No audio detected yet. Check Chrome’s microphone permission and selected input.';
  }
  return '';
}

export function allPointsCovered(state: SessionState): boolean {
  return state.ledger.points.length > 0 && state.ledger.points.every((point) => point.status !== 'pending');
}

export function finishedSummary(state: SessionState): string {
  const points = state.ledger.points;
  const said = points.filter((point) => point.credited).length;
  const mustSaid = points.filter((point) => point.must && point.credited).length;
  return 'Finished · ' + said + ' of ' + points.length + ' points said · ' + mustSaid + ' must-say said';
}

export function finishMetrics(state: SessionState): FinishMetrics {
  const points = state.ledger.points;
  const must = points.filter((point) => point.must);
  return {
    elapsedSec: state.ledger.elapsedSec,
    spareSec: Math.max(0, state.ledger.targetSec - state.ledger.elapsedSec),
    pointsSaid: points.filter((point) => point.credited).length,
    pointsTotal: points.length,
    mustSaid: must.filter((point) => point.credited).length,
    mustTotal: must.length,
    bridgesWritten: state.events.filter((event) => /(?:^|·\s*)bridge shown:/.test(event)).length,
    linesShortened: points.filter((point) => {
      if (point.status === 'dropped') return false;
      const original = state.originals.get(point.id);
      return original !== undefined && original !== point.text;
    }).length,
    linesDropped: points.filter((point) => point.status === 'dropped').length,
    missedMustSay: must.filter((point) => !point.credited).map((point) => point.text),
  };
}

export function completionActivity(state: SessionState): string {
  const metrics = finishMetrics(state);
  return metrics.linesDropped > 0
    ? 'Finished: ' + metrics.pointsSaid + ' of ' + metrics.pointsTotal + ' points said, ' + metrics.linesDropped + ' dropped'
    : 'All points covered';
}

export function finishHeadline(state: SessionState): string {
  const metrics = finishMetrics(state);
  return 'Finished in ' + formatMinutesSeconds(metrics.elapsedSec) + ' · ' +
    formatMinutesSeconds(metrics.spareSec) + ' to spare';
}

export function dropNote(reason: DropReason | undefined, timeRemains: boolean): string {
  const base = reason === 'must-say'
    ? 'Dropped to protect your must-say points.'
    : reason === 'catch-up'
      ? 'Dropped to fit the time.'
      : reason === 'skip'
        ? 'Dropped: you moved ahead.'
        : 'Dropped: no time left.';
  return base + (timeRemains ? ' Say it anyway and it counts.' : '');
}

export interface DroppedItem {
  id: string;
  number: string;
  text: string;
  fullText: string;
  dropReason: DropReason;
  note: string;
}

export function droppedItems(state: SessionState): DroppedItem[] {
  return state.droppedLines.map((line) => ({
    id: line.id,
    number: pointNumber(line.id),
    text: truncateWords(line.text, 8),
    fullText: line.text,
    dropReason: line.dropReason,
    note: dropNote(line.dropReason, true),
  }));
}

export function currentLine(state: SessionState): string {
  if (state.frozen[0]) return state.frozen[0];
  const done = state.ledger.points.length > 0 && state.ledger.points.every((point) => point.status !== 'pending');
  return done ? 'All points covered.' : '';
}

export function nextLine(state: SessionState): string {
  return state.frozen[1] ?? '';
}

export function lastSpokenLine(state: SessionState): string {
  return state.transcript[state.transcript.length - 1] ?? state.partial;
}

export function heardJustNow(state: SessionState): string {
  const source = state.partial.trim() || state.transcript[state.transcript.length - 1] || '';
  const words = source.split(/\s+/).filter(Boolean);
  return words.slice(-8).join(' ');
}

export function comingUp(state: SessionState): ComingUpItem[] {
  const pending = state.ledger.points.filter((point) => point.status === 'pending');
  const frozenIds = new Set<string>();
  for (const text of state.frozen) {
    const match = pending.find((point) =>
      !frozenIds.has(point.id) && (point.text === text || state.originals.get(point.id) === text),
    );
    if (match) frozenIds.add(match.id);
  }
  const items: ComingUpItem[] = [];
  const included = new Set<string>();
  for (const line of state.planned) {
    const point = state.ledger.points.find((candidate) => candidate.id === line.id);
    if (!point || point.status !== 'pending' || frozenIds.has(point.id)) continue;
    included.add(point.id);
    const number = pointNumber(point.id);
    if (line.shortened) {
      const original = state.originals.get(point.id) ?? line.text;
      items.push({
        id: point.id, number, text: line.text, kind: 'shortened',
        originalWords: countWords(original), currentWords: countWords(line.text),
      });
    } else {
      items.push({ id: point.id, number, text: line.text, kind: 'normal' });
    }
  }
  for (const point of state.ledger.points) {
    if (point.status !== 'dropped' || included.has(point.id)) continue;
    const original = state.originals.get(point.id) ?? point.text;
    items.push({
      id: point.id, number: pointNumber(point.id), text: original, kind: 'dropped',
      dropReason: point.dropReason ?? 'time',
    });
  }
  return items;
}

export function mustSayItems(state: SessionState, saidAt: Map<string, number>): MustSayItem[] {
  return state.chips.map((chip) => {
    const label = chip.state === 'said'
      ? 'Said at ' + formatMinutesSeconds(saidAt.get(chip.id) ?? state.ledger.elapsedSec)
      : chip.state === 'scheduled'
        ? 'Scheduled · time reserved'
        : 'At risk';
    return {
      id: chip.id, number: pointNumber(chip.id), text: truncateWords(chip.text), fullText: chip.text,
      state: chip.state, label,
    };
  });
}

function rewriteReason(reason: string): string {
  const lost = /lost '([^']+)'/.exec(reason);
  if (lost) return "Rewrite rejected: it lost the word '" + lost[1] + "'";
  const added = /added '([^']+)'/.exec(reason);
  if (added) return 'Rewrite rejected: it added the name or number ' + added[1];
  if (reason.includes('sentence')) return 'Rewrite rejected: it was not a full spoken sentence';
  if (reason.includes('line-length') || reason.includes('line-limit')) return 'Rewrite rejected: a line was the wrong length';
  if (reason.includes('budget')) return 'Rewrite rejected: it did not fit the time left';
  if (reason.includes('must-say') || reason.includes('drop')) return 'Rewrite rejected: it dropped a must-say point';
  if (reason.includes('numbers')) return 'Rewrite rejected: it changed a number';
  if (reason.includes('negation')) return 'Rewrite rejected: it lost a negation';
  if (reason.includes('coverage') || reason.includes('keeps')) return 'Rewrite rejected: it changed too much of the wording';
  return 'Rewrite rejected: it did not pass the check';
}

export function plainActivity(body: string, state: SessionState): string {
  const said = /^point said p(\d+)/.exec(body);
  if (said) return 'Point ' + said[1] + ' said';
  if (body.startsWith('bridge shown')) {
    const timed = /^bridge shown:[\s\S]* · model (\d+) ms · drift (\d+) ms$/.exec(body);
    if (timed) {
      return 'Bridge written · ' + secondsLabel(Number(timed[1])) +
        ' · shown ' + secondsLabel(Number(timed[2])) + ' after you drifted';
    }
    return state.rewriteMs > 0 ? 'Bridge written · ' + Math.round(state.rewriteMs).toLocaleString('en-US') + ' ms' : 'Bridge written';
  }
  if (body.startsWith('bridge skipped:')) {
    const reason = body.slice('bridge skipped:'.length).trim();
    const plain = reason === '' || reason === 'bridge' || reason === 'check'
      ? 'it did not pass the check'
      : reason.startsWith('bridge request failed')
        ? 'the bridge service did not answer'
        : reason;
    return 'Bridge skipped: ' + plain;
  }
  if (body.startsWith('catch-up applied') || body.startsWith('catch-up repaired')) {
    const shortened = /(\d+) lines? shortened/.exec(body);
    const count = shortened ? Number(shortened[1]) : 0;
    const dropped = state.ledger.points.filter((point) => point.status === 'dropped').length;
    return 'Caught up: ' + count + ' line' + (count === 1 ? '' : 's') + ' shortened' + (dropped > 0 ? ', ' + dropped + ' dropped' : '');
  }
  const kept = /^catch-up kept original \((.*)\)/.exec(body);
  if (kept) return rewriteReason(kept[1]);
  if (body.startsWith('catch-up timed out')) return 'Catch-up took too long, used the plain plan';
  const drop = /^dropped p(\d+) to protect p(\d+)/.exec(body);
  if (drop) return 'Dropped point ' + drop[1] + ' to protect must-say point ' + drop[2];
  return body.replace(/_/g, ' ');
}

export function convertEvent(raw: string, state: SessionState): ActivityEntry {
  const match = /^(\d\d:\d\d:\d\d)\s*·\s*(.*)$/.exec(raw);
  const body = match ? match[2] : raw;
  return { time: formatMinutesSeconds(state.ledger.elapsedSec), text: plainActivity(body, state) };
}
