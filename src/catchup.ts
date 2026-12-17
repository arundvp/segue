import { countWords, markDropped, setPointText, pendingPoints, type Ledger, type Point } from './ledger.ts';
import { initialAlignState, type AlignState, type ScriptWord } from './aligner.ts';
import { catchUpLineCap, catchUpMode, type CatchUpCandidate, type CatchUpMode, type CatchUpPoint } from './verifier.ts';
import { FROZEN_COUNT } from './view.ts';

export const CATCH_UP_PLAN_OVER_BUDGET = 0.35;

export function currentFrozenIds(ledger: Ledger, order: string[]): string[] {
  const pending = pendingPoints(ledger);
  const pendingIds = new Set(pending.map((point) => point.id));
  const ids = (order.length ? order : pending.map((point) => point.id)).filter((id) => pendingIds.has(id));
  return ids.slice(0, FROZEN_COUNT);
}

export function displayedFrozenTexts(ledger: Ledger, order: string[], frozen: string[]): string[] {
  if (order.length) return frozen;
  return pendingPoints(ledger).slice(0, FROZEN_COUNT).map((point) => point.text);
}

export function afterFrozenPoints(ledger: Ledger, order: string[]): Point[] {
  const pending = pendingPoints(ledger);
  const byId = new Map(pending.map((point) => [point.id, point]));
  const ids = (order.length ? order : pending.map((point) => point.id)).filter((id) => byId.has(id));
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
  budget?: number,
  protectedNowId?: string,
): { ledger: Ledger; orderIds: string[]; frozen: string[]; shortened: string[]; lines: Array<{ id: string; text: string }>; dropped: string[] } {
  let next = ledger;
  const lineById = new Map(candidate.lines.map((line) => [line.id, line.text]));
  const frozenSet = new Set(frozenIds);
  const dropped: string[] = [];
  const droppedIds = new Set<string>();
  for (const id of dropIds) {
    if (id === protectedNowId) continue;
    next = markDropped(next, id, 'catch-up');
    dropped.push(id);
    droppedIds.add(id);
  }
  const shortened: string[] = [];
  const lines: Array<{ id: string; text: string }> = [];
  for (const point of eligible) {
    if (droppedIds.has(point.id)) continue;
    if (frozenSet.has(point.id)) continue;
    const text = lineById.get(point.id);
    if (text === undefined) continue;
    const current = next.points.find((candidatePoint) => candidatePoint.id === point.id)?.text ?? point.text;
    if (text === current) continue;
    if (!originals.has(point.id)) originals.set(point.id, point.text);
    next = setPointText(next, point.id, text);
    shortened.push(point.id);
    lines.push({ id: point.id, text });
  }
  if (budget !== undefined) {
    const remaining = eligible.filter((point) => !droppedIds.has(point.id));
    let total = remaining.reduce((sum, point) => {
      const current = next.points.find((candidatePoint) => candidatePoint.id === point.id)?.text ?? point.text;
      return sum + countWords(current);
    }, 0);
    for (let index = remaining.length - 1; index >= 0 && total > budget; index -= 1) {
      const point = remaining[index];
      if (point.must || point.id === protectedNowId || droppedIds.has(point.id)) continue;
      const current = next.points.find((candidatePoint) => candidatePoint.id === point.id)?.text ?? point.text;
      total -= countWords(current);
      next = markDropped(next, point.id, 'catch-up');
      droppedIds.add(point.id);
      dropped.push(point.id);
      const shortenedIndex = shortened.indexOf(point.id);
      if (shortenedIndex >= 0) shortened.splice(shortenedIndex, 1);
      const lineIndex = lines.findIndex((line) => line.id === point.id);
      if (lineIndex >= 0) lines.splice(lineIndex, 1);
    }
  }
  const pendingIds = new Set(next.points.filter((point) => point.status === 'pending').map((point) => point.id));
  const orderIds = [...new Set([...frozenIds, ...eligible.map((point) => point.id)])]
    .filter((id) => pendingIds.has(id) && !droppedIds.has(id));
  const frozen = orderIds
    .slice(0, FROZEN_COUNT)
    .map((id) => next.points.find((point) => point.id === id)?.text ?? '');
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
  const allEligible = catchUpPoints(allPoints, originals);
  const dropIds: string[] = [];
  if (mode === 'minimum') {
    for (const point of allEligible) {
      if (!point.must) dropIds.push(point.id);
    }
  } else {
    let total = allEligible.reduce((sum, point) => sum + point.words, 0);
    const limit = budget * (1 + CATCH_UP_PLAN_OVER_BUDGET);
    for (let index = allEligible.length - 1; index >= 0 && total > limit; index -= 1) {
      const point = allEligible[index];
      if (point.must) continue;
      dropIds.push(point.id);
      total -= point.words;
    }
  }
  const dropped = new Set(dropIds);
  const remainingPoints = allPoints.filter((point) => !dropped.has(point.id));
  const remaining = catchUpPoints(remainingPoints, originals);
  const total = remaining.reduce((sum, point) => sum + point.words, 0);
  const eligible = remaining.map((point) => ({
    ...point,
    cap: catchUpLineCap(point.text, point.words, budget, total),
  }));
  return { eligible, dropIds: [...new Set(dropIds)], budget, mode };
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
