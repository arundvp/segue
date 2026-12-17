import { countWords, markDropped, setPointText, pendingPoints, type Ledger, type Point } from './ledger.ts';
import { initialAlignState, type AlignState, type ScriptWord } from './aligner.ts';
import { catchUpMode, type CatchUpCandidate, type CatchUpMode, type CatchUpPoint } from './verifier.ts';
import { FROZEN_COUNT } from './view.ts';

export function currentFrozenIds(ledger: Ledger, order: string[]): string[] {
  const pending = pendingPoints(ledger);
  const ids = order.length ? order : pending.map((point) => point.id);
  return ids.slice(0, FROZEN_COUNT);
}

export function displayedFrozenTexts(ledger: Ledger, order: string[], frozen: string[]): string[] {
  if (order.length) return frozen;
  return pendingPoints(ledger).slice(0, FROZEN_COUNT).map((point) => point.text);
}

export function afterFrozenPoints(ledger: Ledger, order: string[]): Point[] {
  const pending = pendingPoints(ledger);
  const byId = new Map(pending.map((point) => [point.id, point]));
  const ids = order.length ? order : pending.map((point) => point.id);
  return ids.slice(FROZEN_COUNT).map((id) => byId.get(id)).filter((point): point is Point => point !== undefined);
}


export function afterFrozenBudget(ledger: Ledger, frozenTexts: string[]): number {
  const minutesLeft = Math.max(0, (ledger.targetSec - ledger.elapsedSec) / 60);
  const frozenWords = frozenTexts.reduce((total, text) => total + countWords(text), 0);
  return Math.max(0, Math.round(ledger.paceWpm * minutesLeft) - frozenWords);
}

export function afterFrozenWords(ledger: Ledger, order: string[]): number {
  return afterFrozenPoints(ledger, order).reduce((total, point) => total + countWords(point.text), 0);
}

export function matchingPoints(ledger: Ledger, originals: Map<string, string>): Point[] {
  return ledger.points.map((point) => {
    const original = originals.get(point.id);
    return original === undefined ? point : { ...point, text: original };
  });
}

export function catchUpPoints(points: Point[], originals: Map<string, string>): CatchUpPoint[] {
  return points.map((point) => {
    const text = originals.get(point.id) ?? point.text;
    return { id: point.id, text, must: point.must, words: countWords(text) };
  });
}

export function applyCatchUpToLedger(
  ledger: Ledger,
  eligible: CatchUpPoint[],
  candidate: CatchUpCandidate,
  originals: Map<string, string>,
  frozenIds: string[],
  dropIds: string[] = [],
): { ledger: Ledger; orderIds: string[]; frozen: string[]; shortened: string[]; lines: Array<{ id: string; text: string }>; dropped: string[] } {
  let next = ledger;
  const lineById = new Map(candidate.lines.map((line) => [line.id, line.text]));
  const kept = eligible.filter((point) => lineById.has(point.id));
  const keptIds = new Set(kept.map((point) => point.id));
  const dropped: string[] = [];
  for (const id of dropIds) {
    next = markDropped(next, id, 'catch-up');
    dropped.push(id);
  }
  for (const point of eligible) {
    if (!keptIds.has(point.id)) {
      next = markDropped(next, point.id, 'catch-up');
      dropped.push(point.id);
    }
  }
  const shortened: string[] = [];
  const lines: Array<{ id: string; text: string }> = [];
  for (const point of kept) {
    const text = lineById.get(point.id)!;
    if (!originals.has(point.id)) originals.set(point.id, point.text);
    next = setPointText(next, point.id, text);
    shortened.push(point.id);
    lines.push({ id: point.id, text });
  }
  const frozen = frozenIds.map((id) => next.points.find((point) => point.id === id)?.text ?? '');
  const orderIds = [...frozenIds, ...kept.map((point) => point.id)];
  return { ledger: next, orderIds, frozen, shortened, lines, dropped: [...new Set(dropped)] };
}

export function rewindAlign(next: ScriptWord[], previous: ScriptWord[], position: number): AlignState {
  const pointId = previous[position]?.pointId ?? previous[position - 1]?.pointId;
  const start = pointId ? next.findIndex((word) => word.pointId === pointId) : -1;
  return start >= 0 ? { position: start, unmatched: 0, recent: [], matched: [] } : initialAlignState();
}

export interface CatchUpRequestInput {
  eligible: CatchUpPoint[];
  dropIds: string[];
  budget: number;
  mode: CatchUpMode;
}

export function catchUpRequest(
  ledger: Ledger,
  order: string[],
  frozen: string[],
  originals: Map<string, string>,
): CatchUpRequestInput {
  const allPoints = afterFrozenPoints(ledger, order);
  const frozenTexts = displayedFrozenTexts(ledger, order, frozen);
  const budget = afterFrozenBudget(ledger, frozenTexts);
  const mode = catchUpMode(budget);
  const modelPoints = mode === 'minimum' ? allPoints.filter((point) => point.must) : allPoints;
  const eligible = catchUpPoints(modelPoints, originals);
  const dropIds = mode === 'minimum'
    ? allPoints.filter((point) => !point.must).map((point) => point.id)
    : [];
  return { eligible, dropIds, budget, mode };
}
export function catchUpAppliedEvent(
  mode: string,
  applied: { shortened: number; lines: Array<{ id: string; text: string }>; dropped: string[] },
  ms: number,
  model: string,
  label = 'catch-up applied',
): string {
  const shortened = applied.lines
    .map((line) => line.id + '="' + line.text + '"')
    .join('; ');
  const dropped = applied.dropped.length > 0 ? '; dropped: ' + applied.dropped.join(', ') : '';
  return label + ' (' + mode + ', ' + applied.shortened + ' lines shortened, ' + ms + ' ms, ' + (model || 'unknown') + ')' +
    (shortened ? '; shortened: ' + shortened : '') + dropped;
}

export * from './catchup-run.ts';
