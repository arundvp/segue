export type PointStatus = 'pending' | 'said' | 'dropped';
export type DropReason = 'must-say' | 'time' | 'catch-up' | 'skip';
export type ScriptState = 'ON_SCRIPT' | 'OFF_SCRIPT' | 'SKIPPED';

export interface PointInput {
  id: string;
  text: string;
  must: boolean;
}

export interface Point extends PointInput {
  status: PointStatus;
  dropReason?: DropReason;
  credited: boolean;
  finished: boolean;
}

export interface Ledger {
  points: Point[];
  elapsedSec: number;
  targetSec: number;
  paceWpm: number;
  frozenLines: string[];
  spoken: string[];
  state: ScriptState;
}

export const DEFAULT_PACE_WPM = 150;
const MAX_SPOKEN_SENTENCES = 3;

export function createLedger(points: PointInput[], targetSec: number): Ledger {
  return {
    points: points.map((point) => ({
      ...point, status: 'pending' as const, credited: false, finished: false,
    })),
    elapsedSec: 0,
    targetSec,
    paceWpm: DEFAULT_PACE_WPM,
    frozenLines: [],
    spoken: [],
    state: 'ON_SCRIPT',
  };
}

export function advanceClock(ledger: Ledger, seconds: number): Ledger {
  return { ...ledger, elapsedSec: ledger.elapsedSec + seconds };
}

export function cutTarget(ledger: Ledger, seconds: number): Ledger {
  const floor = ledger.elapsedSec + 30;
  const next = Math.max(floor, ledger.targetSec - seconds);
  return { ...ledger, targetSec: Math.min(ledger.targetSec, next) };
}

export function setState(ledger: Ledger, state: ScriptState): Ledger {
  return { ...ledger, state };
}

export function setPace(ledger: Ledger, paceWpm: number): Ledger {
  return { ...ledger, paceWpm };
}

export function setFrozenLines(ledger: Ledger, lines: string[]): Ledger {
  return { ...ledger, frozenLines: [...lines] };
}

export function markSpoken(ledger: Ledger, sentence: string): Ledger {
  const spoken = [...ledger.spoken, sentence];
  return { ...ledger, spoken: spoken.slice(-MAX_SPOKEN_SENTENCES) };
}

export function markSaid(ledger: Ledger, id: string): Ledger {
  if (!ledger.points.some((point) => point.id === id)) {
    throw new Error(`Unknown point id: ${id}`);
  }
  return {
    ...ledger,
    points: ledger.points.map((point) =>
      point.id === id ? { ...point, status: 'said', credited: true, finished: true } : point,
    ),
  };
}

export function markCredited(ledger: Ledger, id: string): Ledger {
  if (!ledger.points.some((point) => point.id === id)) {
    throw new Error(`Unknown point id: ${id}`);
  }
  return {
    ...ledger,
    points: ledger.points.map((point) =>
      point.id === id ? { ...point, credited: true } : point,
    ),
  };
}

export function markFinished(ledger: Ledger, id: string): Ledger {
  if (!ledger.points.some((point) => point.id === id)) {
    throw new Error(`Unknown point id: ${id}`);
  }
  return {
    ...ledger,
    points: ledger.points.map((point) =>
      point.id === id ? { ...point, status: 'said', finished: true } : point,
    ),
  };
}

export function markDropped(ledger: Ledger, id: string, reason?: DropReason): Ledger {
  if (!ledger.points.some((point) => point.id === id)) {
    throw new Error(`Unknown point id: ${id}`);
  }
  return {
    ...ledger,
    points: ledger.points.map((point) =>
      point.id === id ? { ...point, status: 'dropped', ...(reason ? { dropReason: reason } : {}) } : point,
    ),
  };
}

export function restorePoint(ledger: Ledger, id: string): Ledger {
  if (!ledger.points.some((point) => point.id === id)) {
    throw new Error(`Unknown point id: ${id}`);
  }
  return {
    ...ledger,
    points: ledger.points.map((point) =>
      point.id === id ? { ...point, status: 'pending', dropReason: undefined } : point,
    ),
  };
}

export function setPointText(ledger: Ledger, id: string, text: string): Ledger {
  if (!ledger.points.some((point) => point.id === id)) throw new Error('Unknown point id: ' + id);
  return { ...ledger, points: ledger.points.map((point) => (point.id === id ? { ...point, text } : point)) };
}

export function pendingPoints(ledger: Ledger): Point[] {
  return ledger.points.filter((point) => point.status === 'pending');
}

export function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

export function wordBudget(ledger: Ledger): number {
  const minutesLeft = Math.max(0, (ledger.targetSec - ledger.elapsedSec) / 60);
  const frozenWords = ledger.frozenLines.reduce(
    (total, line) => total + countWords(line),
    0,
  );
  return Math.max(0, Math.round(ledger.paceWpm * minutesLeft) - frozenWords);
}

