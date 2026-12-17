import { countWords, pendingPoints, type Ledger, type Point } from './ledger.ts';

export const RESTORE_MARGIN = 1.15;

export interface Projection {
  pendingWords: number;
  restoredWords: number;
  totalWords: number;
  restoreIds: string[];
}

export function remainingCapacityWords(ledger: Ledger): number {
  const remainingSec = Math.max(0, ledger.targetSec - ledger.elapsedSec);
  return Math.round((ledger.paceWpm * remainingSec) / 60);
}

export function projectedFinishSec(ledger: Ledger, words: number): number {
  if (ledger.paceWpm <= 0) return ledger.elapsedSec;
  return ledger.elapsedSec + (words / ledger.paceWpm) * 60;
}

function activePointId(ledger: Ledger, orderOrActive?: string[] | string): string | undefined {
  if (typeof orderOrActive === 'string') return orderOrActive;
  if (Array.isArray(orderOrActive) && orderOrActive.length > 0) return orderOrActive[0];
  return pendingPoints(ledger)[0]?.id;
}

function hasPassed(ledger: Ledger, point: Point, activeId: string | undefined): boolean {
  const index = ledger.points.findIndex((candidate) => candidate.id === point.id);
  if (index < 0) return true;
  if (!activeId) return true;
  const activeIndex = ledger.points.findIndex((candidate) => candidate.id === activeId);
  if (activeIndex >= 0 && index < activeIndex) return true;
  return ledger.points.some((candidate, candidateIndex) =>
    candidateIndex > index && (candidate.status === 'said' || candidate.credited),
  );
}

export function projectionFor(ledger: Ledger, orderOrActive?: string[] | string): Projection {
  const pending = pendingPoints(ledger);
  const pendingWords = pending.reduce((total, point) => total + countWords(point.text), 0);
  const capacity = remainingCapacityWords(ledger);
  const activeId = activePointId(ledger, orderOrActive);
  let totalWords = pendingWords;
  const restoreIds: string[] = [];
  for (const point of ledger.points) {
    if (point.status !== 'dropped' || point.must) continue;
    if (point.dropReason === 'catch-up' || point.dropReason === 'skip') continue;
    if (hasPassed(ledger, point, activeId)) continue;
    const nextWords = totalWords + countWords(point.text);
    if (nextWords * RESTORE_MARGIN <= capacity) {
      totalWords = nextWords;
      restoreIds.push(point.id);
    }
  }
  return {
    pendingWords,
    restoredWords: totalWords - pendingWords,
    totalWords,
    restoreIds,
  };
}
