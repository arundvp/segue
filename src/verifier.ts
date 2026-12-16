import { countWords, pendingPoints, wordBudget, type Ledger } from './ledger.ts';
import { fuzzyMatch, isCommon, normalize } from './aligner.ts';
import { canonicalizeWords, numberKey } from './numbers.ts';

export interface Schedule {
  order: string[];
  drops: string[];
}

export type CheckName = 'budget' | 'must-say' | 'already-said' | 'duplicate' | 'drop' | 'bridge';
export type CheckResult = 'pass' | CheckName;
export type VerifyResult = { ok: true } | { ok: false; failed: CheckName };

function wordsOf(schedule: Schedule, ledger: Ledger): number {
  return schedule.order.reduce((total, id) => {
    const point = ledger.points.find((candidate) => candidate.id === id);
    return total + (point ? countWords(point.text) : 0);
  }, 0);
}

export function checkBudget(schedule: Schedule, ledger: Ledger): CheckResult {
  return wordsOf(schedule, ledger) <= wordBudget(ledger) ? 'pass' : 'budget';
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

export function checkBridge(text: string, ledger: Ledger, spoken: string[]): CheckResult {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 22 || /[-\u2013\u2014]\s*$/.test(text.trim())) return 'bridge';
  const source = new Set([...ledger.points.map((point) => point.text), ...spoken].join(' ').split(/\s+/).map(normalizeWord).filter(Boolean));
  for (let i = 0; i < words.length; i += 1) {
    const raw = words[i];
    const word = normalizeWord(raw);
    if (/\d/.test(raw) && !source.has(word)) return 'bridge';
    if (i > 0 && /^[A-Z]/.test(raw) && !source.has(word)) return 'bridge';
  }
  return 'pass';
}

export function verifySchedule(schedule: Schedule, ledger: Ledger): VerifyResult {
  const results = [checkBudget(schedule, ledger), checkMustSay(schedule, ledger), checkSaidIds(schedule, ledger), checkDuplicates(schedule, ledger), checkDrop(schedule, ledger)];
  for (const result of results) if (result !== 'pass') return { ok: false, failed: result };
  return { ok: true };
}

export interface CatchUpPoint { id: string; text: string; must: boolean; words: number; }
export interface CatchUpLine { id: string; text: string; }
export interface CatchUpCandidate { lines: CatchUpLine[]; drops: string[]; }
export type CatchUpCheck = 'unknown' | 'already-said' | 'duplicate' | 'drop' | 'must-say' | 'budget' | 'line-length' | 'numbers' | 'names' | 'negation' | 'coverage';

export type CatchUpResult = 'pass' | CatchUpCheck;

export function catchUpWords(candidate: CatchUpCandidate): number {
  return candidate.lines.reduce((total, line) => total + countWords(line.text), 0);
}

function numberKeys(text: string): Set<string> {
  return new Set(
    canonicalizeWords(text.split(/\s+/).filter(Boolean))
      .map((token) => numberKey(token))
      .filter((key): key is string => key !== null),
  );
}

export function numbersMatch(original: string, line: string): boolean {
  const before = numberKeys(original);
  const after = numberKeys(line);
  for (const key of before) if (!after.has(key)) return false;
  for (const key of after) if (!before.has(key)) return false;
  return true;
}

export function hasNegation(text: string): boolean {
  return text.split(/\s+/).some((word) => {
    const lower = word.toLowerCase();
    return lower === 'not' || lower === 'no' || lower === 'never' || lower.includes("n't");
  });
}

export function namesAllowed(original: string, line: string): boolean {
  const source = new Set(original.split(/\s+/).map(normalize).filter(Boolean));
  const words = line.split(/\s+/).filter(Boolean);
  return words.every((word, index) => index === 0 || !/^[A-Z]/.test(word) || source.has(normalize(word)));
}

function nonCommon(text: string): string[] {
  return text.split(/\s+/).filter((word) => normalize(word) !== '' && !isCommon(word));
}

export function overlapEnough(original: string, line: string): boolean {
  const lineWords = nonCommon(line);
  if (lineWords.length === 0) return nonCommon(original).length === 0;
  const source = original.split(/\s+/).filter((word) => normalize(word) !== '');
  const kept = lineWords.filter((word) => source.some((candidate) => fuzzyMatch(word, candidate))).length;
  return kept * 2 >= lineWords.length;
}

export function checkStructure(candidate: CatchUpCandidate, ledger: Ledger, points: CatchUpPoint[]): CatchUpResult {
  const ledgerById = new Map(ledger.points.map((point) => [point.id, point]));
  const eligible = new Map(points.map((point) => [point.id, point]));
  const seen = new Set<string>();
  for (const id of [...candidate.lines.map((line) => line.id), ...candidate.drops]) {
    if (seen.has(id)) return 'duplicate';
    seen.add(id);
    const known = ledgerById.get(id);
    if (!known) return 'unknown';
    if (known.status === 'said') return 'already-said';
    if (!eligible.has(id)) return 'unknown';
  }
  for (const id of candidate.drops) if (eligible.get(id)?.must) return 'drop';
  const kept = new Set(candidate.lines.map((line) => line.id));
  for (const point of points) if (point.must && !kept.has(point.id)) return 'must-say';
  return 'pass';
}

export function verifyCatchUp(
  candidate: CatchUpCandidate,
  ledger: Ledger,
  points: CatchUpPoint[],
  budget: number,
): CatchUpResult {
  const structure = checkStructure(candidate, ledger, points);
  if (structure !== 'pass') return structure;
  const total = catchUpWords(candidate);
  if (total > budget || total < budget * 0.6) return 'budget';
  const byId = new Map(points.map((point) => [point.id, point]));
  for (const line of candidate.lines) {
    const original = byId.get(line.id)!.text;
    if (countWords(line.text) > countWords(original) || countWords(line.text) > 22) return 'line-length';
  }
  for (const line of candidate.lines) if (!numbersMatch(byId.get(line.id)!.text, line.text)) return 'numbers';
  for (const line of candidate.lines) if (!namesAllowed(byId.get(line.id)!.text, line.text)) return 'names';
  for (const line of candidate.lines) {
    const original = byId.get(line.id)!.text;
    if (hasNegation(original) && !hasNegation(line.text)) return 'negation';
  }
  for (const line of candidate.lines) if (!overlapEnough(byId.get(line.id)!.text, line.text)) return 'coverage';
  return 'pass';
}

export function selectCatchUp(
  candidates: CatchUpCandidate[],
  ledger: Ledger,
  points: CatchUpPoint[],
  budget: number,
): { ok: true; candidate: CatchUpCandidate; words: number } | { ok: false; reasons: string[] } {
  let best: { candidate: CatchUpCandidate; words: number } | null = null;
  const reasons: string[] = [];
  for (const candidate of candidates) {
    const verdict = verifyCatchUp(candidate, ledger, points, budget);
    if (verdict !== 'pass') {
      reasons.push(verdict);
      continue;
    }
    const words = catchUpWords(candidate);
    if (!best || Math.abs(budget - words) < Math.abs(budget - best.words)) best = { candidate, words };
  }
  return best ? { ok: true, ...best } : { ok: false, reasons };
}