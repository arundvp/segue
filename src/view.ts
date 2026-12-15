import type { Ledger } from './ledger.ts';
import type { PlanLine } from './verifier.ts';

export type ChipState = 'said' | 'scheduled' | 'at risk';

export interface Chip {
  id: string;
  text: string;
  state: ChipState;
}

export interface SessionState {
  ledger: Ledger;
  frozen: string[];
  planned: PlanLine[];
  chips: Chip[];
  model: string;
  rewriteMs: number;
  rewriting: boolean;
  error: string;
  keptReason: string;
  missed: string[];
}

export const FROZEN_COUNT = 2;

export type SpokenLine = Exclude<PlanLine, { kind: 'drop' }>;

export function spokenLines(lines: PlanLine[]): SpokenLine[] {
  return lines.filter((line): line is SpokenLine => line.kind !== 'drop');
}

export function plannedForDisplay(lines: PlanLine[]): PlanLine[] {
  const frozen = new Set<PlanLine>(spokenLines(lines).slice(0, FROZEN_COUNT));
  return lines.filter((line) => !frozen.has(line));
}

export function chipsFor(ledger: Ledger, lines: PlanLine[]): Chip[] {
  const scheduled = new Set(
    lines.filter((line) => line.kind === 'point').map((line) => (line as { id: string }).id),
  );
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
