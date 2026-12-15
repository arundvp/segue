import { pendingPoints, wordBudget, type Ledger } from './ledger.ts';

export type PlanLine =
  | { kind: 'bridge'; text: string }
  | { kind: 'point'; id: string; text: string }
  | { kind: 'drop'; id: string };

export type CheckName =
  | 'word-budget'
  | 'must-say'
  | 'already-said'
  | 'bridge'
  | 'sentence'
  | 'drop';

export type CheckResult = 'pass' | CheckName;
export type VerifyResult = { ok: true } | { ok: false; failed: CheckName };

export const MAX_SENTENCE_WORDS = 22;
const MIN_BUDGET_RATIO = 0.85;
const MAX_BUDGET_RATIO = 1.05;
const MARKUP = /[*_#<>\[\]{}~^]/;
const PARENTHESIS = /\(|\)/;

function prose(lines: PlanLine[]): string[] {
  return lines
    .filter((line) => line.kind !== 'drop')
    .map((line) => line.text);
}

function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

export function checkWordBudget(lines: PlanLine[], ledger: Ledger): CheckResult {
  const total = prose(lines).reduce((sum, text) => sum + wordCount(text), 0);
  const budget = wordBudget(ledger);
  if (budget <= 0) {
    return total === 0 ? 'pass' : 'word-budget';
  }
  const within =
    total >= budget * MIN_BUDGET_RATIO && total <= budget * MAX_BUDGET_RATIO;
  return within ? 'pass' : 'word-budget';
}

export function checkMustSay(lines: PlanLine[], ledger: Ledger): CheckResult {
  const counts = new Map<string, number>();
  for (const line of lines) {
    if (line.kind === 'point') {
      counts.set(line.id, (counts.get(line.id) ?? 0) + 1);
    }
  }
  for (const point of pendingPoints(ledger)) {
    if (point.must && counts.get(point.id) !== 1) {
      return 'must-say';
    }
  }
  return 'pass';
}

export function checkSaidIds(lines: PlanLine[], ledger: Ledger): CheckResult {
  const said = new Set(
    ledger.points.filter((point) => point.status === 'said').map((p) => p.id),
  );
  for (const line of lines) {
    if (line.kind !== 'bridge' && said.has(line.id)) {
      return 'already-said';
    }
  }
  return 'pass';
}

export function checkBridge(lines: PlanLine[], ledger: Ledger): CheckResult {
  if (ledger.state === 'OFF_SCRIPT') {
    return lines[0]?.kind === 'bridge' ? 'pass' : 'bridge';
  }
  const hasBridge = lines.some((line) => line.kind === 'bridge');
  return hasBridge ? 'bridge' : 'pass';
}

export function checkSentenceShape(lines: PlanLine[]): CheckResult {
  for (const text of prose(lines)) {
    if (wordCount(text) > MAX_SENTENCE_WORDS) {
      return 'sentence';
    }
    if (MARKUP.test(text) || PARENTHESIS.test(text)) {
      return 'sentence';
    }
  }
  return 'pass';
}

export function checkDrop(lines: PlanLine[], ledger: Ledger): CheckResult {
  const byId = new Map(ledger.points.map((point) => [point.id, point]));
  for (const line of lines) {
    if (line.kind !== 'drop') {
      continue;
    }
    const point = byId.get(line.id);
    if (!point || point.must) {
      return 'drop';
    }
  }
  return 'pass';
}

export function verifyPlan(lines: PlanLine[], ledger: Ledger): VerifyResult {
  const checks: CheckResult[] = [
    checkWordBudget(lines, ledger),
    checkMustSay(lines, ledger),
    checkSaidIds(lines, ledger),
    checkBridge(lines, ledger),
    checkSentenceShape(lines),
    checkDrop(lines, ledger),
  ];
  for (const result of checks) {
    if (result !== 'pass') {
      return { ok: false, failed: result };
    }
  }
  return { ok: true };
}
