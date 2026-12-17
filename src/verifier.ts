import { countWords, pendingPoints, type Ledger } from './ledger.ts';
import { repeatsPoint } from './view.ts';
import { remainingCapacityWords } from './projection.ts';

export interface Schedule { order: string[]; drops: string[]; }
export type CheckName = 'budget' | 'must-say' | 'already-said' | 'duplicate' | 'drop' | 'bridge';
export type CheckResult = 'pass' | CheckName;
export type VerifyResult = { ok: true } | { ok: false; failed: CheckName };
export type BridgeCheckResult =
  | 'pass'
  | 'empty'
  | 'too long'
  | 'ends with a dash'
  | 'new number'
  | 'new name'
  | 'repeats the next point';

function wordsOf(schedule: Schedule, ledger: Ledger): number {
  return schedule.order.reduce((total, id) => {
    const point = ledger.points.find((candidate) => candidate.id === id);
    return total + (point ? countWords(point.text) : 0);
  }, 0);
}

export function checkBudget(schedule: Schedule, ledger: Ledger): CheckResult {
  return wordsOf(schedule, ledger) <= remainingCapacityWords(ledger) ? 'pass' : 'budget';
}

export function checkMustSay(schedule: Schedule, ledger: Ledger): CheckResult {
  for (const point of pendingPoints(ledger)) {
    if (!point.must) continue;
    if (schedule.drops.includes(point.id) || !schedule.order.includes(point.id)) return 'must-say';
  }
  return 'pass';
}

export function checkSaidIds(schedule: Schedule, ledger: Ledger): CheckResult {
  const said = new Set(ledger.points.filter((point) => point.status === 'said').map((point) => point.id));
  for (const id of [...schedule.order, ...schedule.drops]) if (said.has(id)) return 'already-said';
  return 'pass';
}

export function checkDuplicates(schedule: Schedule, ledger: Ledger): CheckResult {
  const known = new Set(ledger.points.map((point) => point.id));
  const seen = new Set<string>();
  for (const id of [...schedule.order, ...schedule.drops]) {
    if (!known.has(id) || seen.has(id)) return 'duplicate';
    seen.add(id);
  }
  return 'pass';
}

export function checkDrop(schedule: Schedule, ledger: Ledger): CheckResult {
  for (const id of schedule.drops) {
    const point = ledger.points.find((candidate) => candidate.id === id);
    if (!point || point.must) return 'drop';
  }
  return 'pass';
}

const normalizeWord = (word: string): string => word.toLowerCase().replace(/[^a-z0-9]/g, '');

export function checkBridge(text: string, ledger: Ledger, spoken: string[], nextText = ''): BridgeCheckResult {
  const trimmed = text.trim();
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'empty';
  if (words.length > 22) return 'too long';
  if (/[-\u2013\u2014]\s*$/.test(trimmed)) return 'ends with a dash';
  const source = new Set([...ledger.points.map((point) => point.text), ...spoken].join(' ').split(/\s+/).map(normalizeWord).filter(Boolean));
  for (let i = 0; i < words.length; i += 1) {
    const raw = words[i];
    const word = normalizeWord(raw);
    if (/\d/.test(raw) && !source.has(word)) return 'new number';
    if (i > 0 && /^[A-Z]/.test(raw) && !source.has(word)) return 'new name';
  }
  if (nextText.trim() !== '' && repeatsPoint(trimmed, nextText)) return 'repeats the next point';
  return 'pass';
}

export function verifySchedule(schedule: Schedule, ledger: Ledger): VerifyResult {
  const results = [checkBudget(schedule, ledger), checkMustSay(schedule, ledger), checkSaidIds(schedule, ledger), checkDuplicates(schedule, ledger), checkDrop(schedule, ledger)];
  for (const result of results) if (result !== 'pass') return { ok: false, failed: result };
  return { ok: true };
}

export * from './catchup-verify.ts';
