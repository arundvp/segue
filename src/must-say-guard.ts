import { countWords, markDropped, pendingPoints, type Ledger } from './ledger.ts';
import { currentFrozenIds } from './catchup.ts';
import { frozenTexts } from './view.ts';

export interface MustSayDrop {
  id: string;
  protect: string;
}

export interface MustSayGuardResult {
  ledger: Ledger;
  order: string[];
  frozen: string[];
  drops: MustSayDrop[];
}

export function runMustSayGuard(input: {
  ledger: Ledger;
  order: string[];
  frozen: string[];
  started: (id: string) => boolean;
  keep?: (id: string) => boolean;
  remainingWords?: (id: string) => number;
}): MustSayGuardResult {
  const { ledger } = input;
  const pending = pendingPoints(ledger);
  const must = pending.filter((point) => point.must);
  if (must.length === 0) return { ledger, order: input.order, frozen: input.frozen, drops: [] };
  const remainingWords = (id: string): number => {
    if (input.remainingWords) return Math.max(0, input.remainingWords(id));
    const point = ledger.points.find((candidate) => candidate.id === id);
    return point ? countWords(point.text) : 0;
  };
  const timeLeft = Math.max(0, ledger.targetSec - ledger.elapsedSec);
  const capacity = (ledger.paceWpm * timeLeft) / 60;
  const reserved = must.reduce((total, point) => total + remainingWords(point.id), 0) * 1.1;
  let leftover = capacity - reserved;
  const frozenIds = currentFrozenIds(ledger, input.order);
  const firstFrozen = frozenIds[0];
  const indexById = new Map(ledger.points.map((point, index) => [point.id, index]));
  const dropIds = new Set<string>();
  const drops: MustSayDrop[] = [];
  for (const point of pending) {
    if (point.must) continue;
    const words = remainingWords(point.id);
    if (input.keep?.(point.id)) {
      leftover -= words;
      continue;
    }
    if (point.id === firstFrozen || input.started(point.id)) {
      leftover -= words;
      continue;
    }
    if (words <= leftover + 1e-9) {
      leftover -= words;
      continue;
    }
    dropIds.add(point.id);
    const pointIndex = indexById.get(point.id) ?? -1;
    const mustNeedingTime = must.filter((candidate) => remainingWords(candidate.id) > 0);
    const after = mustNeedingTime.find((candidate) => (indexById.get(candidate.id) ?? -1) > pointIndex);
    const before = [...mustNeedingTime].reverse().find((candidate) => (indexById.get(candidate.id) ?? -1) < pointIndex);
    const protect = after ?? before;
    drops.push({ id: point.id, protect: protect ? protect.id : 'the clock' });
  }
  if (dropIds.size === 0) {
    return { ledger, order: input.order, frozen: input.frozen, drops: [] };
  }
  let next = ledger;
  for (const id of dropIds) {
    next = markDropped(next, id, 'must-say');
  }
  const pendingIds = new Set(pending.map((point) => point.id));
  const baseOrder = input.order.length ? input.order : pending.map((point) => point.id);
  const order = baseOrder.filter((id) => pendingIds.has(id) && !dropIds.has(id));
  const frozen = order.length ? frozenTexts(order, next) : [];
  return { ledger: next, order, frozen, drops };
}
