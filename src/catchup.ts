import { countWords, markDropped, setPointText, pendingPoints, type Ledger, type Point } from './ledger.ts';
import { initialAlignState, type AlignState, type ScriptWord } from './aligner.ts';
import { catchUpLineCap, catchUpMode, MIN_SENTENCE_WORDS, type CatchUpCandidate, type CatchUpMode, type CatchUpPoint } from './verifier.ts';
import { FROZEN_COUNT } from './view.ts';

export const CATCH_UP_PLAN_OVER_BUDGET = 0.35;

export function pendingOrderIds(ledger: Ledger, order: string[]): string[] {
  const pending = pendingPoints(ledger);
  const pendingIds = new Set(pending.map((point) => point.id));
  return (order.length ? order : pending.map((point) => point.id)).filter((id) => pendingIds.has(id));
}

export function currentFrozenIds(ledger: Ledger, order: string[]): string[] {
  return pendingOrderIds(ledger, order).slice(0, FROZEN_COUNT);
}

export function displayedFrozenTexts(ledger: Ledger, order: string[], frozen: string[]): string[] {
  if (order.length) return frozen;
  return pendingPoints(ledger).slice(0, FROZEN_COUNT).map((point) => point.text);
}

export function afterFrozenPoints(ledger: Ledger, order: string[]): Point[] {
  const pending = pendingPoints(ledger);
  const byId = new Map(pending.map((point) => [point.id, point]));
  const ids = pendingOrderIds(ledger, order);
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
  lockedIds?: string[],
): { ledger: Ledger; orderIds: string[]; frozen: string[]; shortened: string[]; lines: Array<{ id: string; text: string }>; dropped: string[] } {
  let next = ledger;
  const lineById = new Map(candidate.lines.map((line) => [line.id, line.text]));
  const locked = new Set(lockedIds ?? frozenIds);
  const activeEligible = eligible.filter((point) =>
    next.points.some((candidatePoint) => candidatePoint.id === point.id && candidatePoint.status === 'pending'),
  );
  const dropped: string[] = [];
  const droppedIds = new Set<string>();
  for (const id of dropIds) {
    if (id === protectedNowId || locked.has(id)) continue;
    if (!next.points.some((point) => point.id === id && point.status === 'pending')) continue;
    next = markDropped(next, id, 'catch-up');
    dropped.push(id);
    droppedIds.add(id);
  }
  const shortened: string[] = [];
  const lines: Array<{ id: string; text: string }> = [];
  for (const point of activeEligible) {
    if (droppedIds.has(point.id)) continue;
    if (locked.has(point.id)) continue;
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
    const remaining = activeEligible.filter((point) => !droppedIds.has(point.id));
    let total = remaining.reduce((sum, point) => {
      const current = next.points.find((candidatePoint) => candidatePoint.id === point.id)?.text ?? point.text;
      return sum + countWords(current);
    }, 0);
    for (let index = remaining.length - 1; index >= 0 && total > budget; index -= 1) {
      const point = remaining[index];
      if (point.must || point.id === protectedNowId || locked.has(point.id) || droppedIds.has(point.id)) continue;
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
  const orderIds = [...new Set([...frozenIds, ...activeEligible.map((point) => point.id)])]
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

export interface CatchUpScope {
  frozenIds: string[];
  lockedIds: string[];
  points: Point[];
  budget: number;
  mode: CatchUpMode;
  dropIds: string[];
  eligible: CatchUpPoint[];
}

function catchUpDropIds(points: CatchUpPoint[], budget: number, mode: CatchUpMode): string[] {
  const dropIds: string[] = [];
  if (mode === 'minimum') {
    for (const point of points) {
      if (!point.must) dropIds.push(point.id);
    }
  } else {
    let total = points.reduce((sum, point) => sum + point.words, 0);
    const limit = budget * (1 + CATCH_UP_PLAN_OVER_BUDGET);
    for (let index = points.length - 1; index >= 0 && total > limit; index -= 1) {
      const point = points[index];
      if (point.must) continue;
      dropIds.push(point.id);
      total -= point.words;
    }
  }
  return [...new Set(dropIds)];
}

function scopeFor(
  ledger: Ledger,
  order: string[],
  originals: Map<string, string>,
  includeNext: boolean,
): CatchUpScope {
  const pending = pendingPoints(ledger);
  const byId = new Map(pending.map((point) => [point.id, point]));
  const ids = pendingOrderIds(ledger, order);
  const frozenIds = ids.slice(0, FROZEN_COUNT);
  const nowId = frozenIds[0];
  const nextId = frozenIds[1];
  const nextPoint = nextId ? byId.get(nextId) : undefined;
  const lockedIds = [nowId, ...(nextId && !includeNext ? [nextId] : [])]
    .filter((id): id is string => id !== undefined);
  const lockedTexts = lockedIds
    .map((id) => byId.get(id)?.text)
    .filter((text): text is string => text !== undefined);
  const budget = afterFrozenBudget(ledger, lockedTexts);
  const points = [
    ...(includeNext && nextPoint ? [nextPoint] : []),
    ...afterFrozenPoints(ledger, order),
  ];
  const allEligible = catchUpPoints(points, originals);
  const mode = catchUpMode(budget);
  const dropIds = catchUpDropIds(allEligible, budget, mode);
  const dropped = new Set(dropIds);
  const remaining = catchUpPoints(points.filter((point) => !dropped.has(point.id)), originals);
  const total = remaining.reduce((sum, point) => sum + point.words, 0);
  const eligible = remaining.map((point) => ({
    ...point,
    cap: catchUpLineCap(point.text, point.words, budget, total),
  }));
  return { frozenIds, lockedIds, points, budget, mode, dropIds, eligible };
}

export function catchUpScope(
  ledger: Ledger,
  order: string[],
  originals: Map<string, string>,
  nextStarted: boolean,
): CatchUpScope {
  const pending = pendingPoints(ledger);
  const nextId = pendingOrderIds(ledger, order)[1];
  const nextPoint = nextId ? pending.find((point) => point.id === nextId) : undefined;
  const canIncludeNext = nextPoint !== undefined && !nextStarted;
  const initial = scopeFor(ledger, order, originals, canIncludeNext);
  if (!canIncludeNext || nextId === undefined) return initial;
  const nextEligible = initial.eligible.find((point) => point.id === nextId);
  const original = originals.get(nextId) ?? nextPoint?.text ?? '';
  const words = countWords(original);
  const cap = nextEligible?.cap;
  const canShorten = cap !== undefined && cap < words && cap >= MIN_SENTENCE_WORDS;
  return canShorten ? initial : scopeFor(ledger, order, originals, false);
}

export function catchUpRequest(
  ledger: Ledger,
  order: string[],
  _frozen: string[],
  originals: Map<string, string>,
  nextStarted = true,
): CatchUpRequestInput {
  const scope = catchUpScope(ledger, order, originals, nextStarted);
  return { eligible: scope.eligible, dropIds: scope.dropIds, budget: scope.budget, mode: scope.mode };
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
