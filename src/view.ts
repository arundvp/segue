import { countWords, pendingPoints, type Ledger } from './ledger.ts';

export type ChipState = 'said' | 'scheduled' | 'at risk';

export interface Chip {
  id: string;
  text: string;
  state: ChipState;
}

export interface PlannedLine {
  id: string;
  text: string;
  shortened?: boolean;
}

export interface SessionState {
  ledger: Ledger;
  frozen: string[];
  planned: PlannedLine[];
  chips: Chip[];
  model: string;
  rewriteMs: number;
  rewriting: boolean;
  error: string;
  keptReason: string;
  caughtUpMs: number | null;
  bridge: string;
  partial: string;
  transcript: string[];
  missed: string[];
  events: string[];
  originals: Map<string, string>;
  nextShortened?: { originalWords: number; currentWords: number };
}

export const FROZEN_COUNT = 2;

export function plannedForDisplay(order: string[], ledger: Ledger, shortened: Set<string> = new Set()): PlannedLine[] {
  return order
    .filter((id) => ledger.points.some((candidate) => candidate.id === id && candidate.status === 'pending'))
    .slice(FROZEN_COUNT)
    .map((id) => {
      const point = ledger.points.find((candidate) => candidate.id === id);
    const line: PlannedLine = { id, text: point?.text ?? '' };
    if (shortened.has(id)) line.shortened = true;
    return line;
  });
}

export function chipsFor(ledger: Ledger, order: string[]): Chip[] {
  const scheduled = new Set(order);
  return ledger.points
    .filter((point) => point.must)
    .map((point) => ({
      id: point.id,
      text: point.text,
      state:
        point.credited
          ? 'said'
          : scheduled.has(point.id)
            ? 'scheduled'
            : 'at risk',
    }));
}

export function repeatsPoint(bridge: string, nextText: string): boolean {
  const clean = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const nextWords = clean(nextText).split(' ').filter(Boolean);
  const text = clean(bridge);
  if (nextWords.length <= 2) {
    return nextWords.some((word) => word.length >= 3 && (' ' + text + ' ').includes(' ' + word + ' '));
  }
  return text.endsWith(nextWords.join(' '));
}

export function nextOrder(order: string[], ledger: Ledger): string[] {
  const pending = new Set(ledger.points.filter((point) => point.status === 'pending').map((point) => point.id));
  return order.filter((id) => pending.has(id));
}

export function frozenTexts(order: string[], ledger: Ledger): string[] {
  return order
    .filter((id) => ledger.points.some((point) => point.id === id && point.status === 'pending'))
    .slice(0, FROZEN_COUNT)
    .map((id) => ledger.points.find((point) => point.id === id)?.text ?? '');
}
export interface SessionStateParts {
  ledger: Ledger;
  order: string[];
  frozen: string[];
  missedIds: string[];
  shortened: Set<string>;
  bridge: string;
  buffer: string[];
  transcript: string[];
  events: string[];
  model: string;
  rewriteMs: number;
  rewriting: boolean;
  error: string;
  keptReason: string;
  caughtUpMs: number | null;
  originals: Map<string, string>;
}

export function sessionStateFor(parts: SessionStateParts): SessionState {
  const pending = pendingPoints(parts.ledger);
  const pendingIds = new Set(pending.map((point) => point.id));
  const order = parts.order.length
    ? parts.order.filter((id) => pendingIds.has(id))
    : pending.map((point) => point.id);
  const missed = parts.missedIds.map((id) => parts.ledger.points.find((point) => point.id === id)?.text ?? '').filter(Boolean);
  const nextId = order[1];
  const nextPoint = nextId ? parts.ledger.points.find((point) => point.id === nextId) : undefined;
  const nextOriginal = nextId ? parts.originals.get(nextId) : undefined;
  const nextShortened = nextId && nextPoint && nextOriginal !== undefined && parts.shortened.has(nextId)
    ? { originalWords: countWords(nextOriginal), currentWords: countWords(nextPoint.text) }
    : undefined;
  return {
    ledger: parts.ledger,
    frozen: frozenTexts(order, parts.ledger),
    missed,
    planned: plannedForDisplay(order, parts.ledger, parts.shortened),
    chips: chipsFor(parts.ledger, order),
    bridge: parts.bridge,
    partial: parts.buffer.join(' '),
    transcript: parts.transcript,
    events: parts.events,
    originals: parts.originals,
    nextShortened,
    model: parts.model,
    rewriteMs: parts.rewriteMs,
    rewriting: parts.rewriting,
    error: parts.error,
    keptReason: parts.keptReason,
    caughtUpMs: parts.caughtUpMs,
  };
}
