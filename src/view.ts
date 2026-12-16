import type { Ledger } from './ledger.ts';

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
}

export const FROZEN_COUNT = 2;

export function plannedForDisplay(order: string[], ledger: Ledger, shortened: Set<string> = new Set()): PlannedLine[] {
  return order.slice(FROZEN_COUNT).map((id) => {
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
        point.status === 'said'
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
  return order.slice(0, FROZEN_COUNT).map((id) => ledger.points.find((point) => point.id === id)?.text ?? '');
}
