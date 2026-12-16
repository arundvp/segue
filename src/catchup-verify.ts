import { countWords, type Ledger } from './ledger.ts';
import { fuzzyMatch, isCommon, normalize } from './aligner.ts';
import { canonicalizeWords, numberKey } from './numbers.ts';

export interface CatchUpPoint { id: string; text: string; must: boolean; words: number; }
export interface CatchUpLine { id: string; text: string; }
export interface CatchUpCandidate { lines: CatchUpLine[]; drops: string[]; }
export type CatchUpCheck = 'unknown' | 'already-said' | 'duplicate' | 'drop' | 'must-say' | 'budget' | 'line-limit' | 'line-length' | 'numbers' | 'names' | 'negation' | 'coverage' | 'sentence';
export type CatchUpResult = 'pass' | CatchUpCheck;
export interface CatchUpFailure { check: CatchUpCheck; pointId?: string; token?: string; message: string; }
export const MINIMUM_BUDGET = 10;
export const MINIMUM_RATIO = 0.6;
export type CatchUpMode = 'normal' | 'minimum';
export function catchUpMode(budget: number): CatchUpMode { return budget < MINIMUM_BUDGET ? 'minimum' : 'normal'; }

export function catchUpWords(candidate: CatchUpCandidate): number { return candidate.lines.reduce((total, line) => total + countWords(line.text), 0); }

const IGNORED_NUMBER_WORDS = new Set(['one', 'first', 'second']);

function numberEntries(text: string): Map<string, string> {
  const entries = new Map<string, string>();
  for (const token of canonicalizeWords(text.split(/\s+/).filter(Boolean))) {
    if (IGNORED_NUMBER_WORDS.has(normalize(token))) continue;
    const key = numberKey(token);
    if (key !== null && !entries.has(key)) entries.set(key, token);
  }
  return entries;
}

export type NumberMatchDetail = { ok: true } | { ok: false; kind: 'lost' | 'added'; token: string };

export function numbersMatchDetail(original: string, line: string): NumberMatchDetail {
  const before = numberEntries(original);
  const after = numberEntries(line);
  for (const [key, token] of before) if (!after.has(key)) return { ok: false, kind: 'lost', token };
  for (const [key, token] of after) if (!before.has(key)) return { ok: false, kind: 'added', token };
  return { ok: true };
}

export function numbersMatch(original: string, line: string): boolean { return numbersMatchDetail(original, line).ok; }

function negationWord(word: string): boolean {
  const lower = word.toLowerCase().replace(/[^a-z']/g, '');
  return lower === 'not' || lower === 'no' || lower === 'never' || lower === 'without' || lower.includes("n't");
}

export function hasNegation(text: string): boolean { return text.split(/\s+/).some(negationWord); }

function namesOffending(original: string, line: string): string | null {
  const source = new Set(original.split(/\s+/).map(normalize).filter(Boolean));
  const words = line.split(/\s+/).filter(Boolean);
  for (let i = 1; i < words.length; i += 1) {
    if (/^[A-Z]/.test(words[i]) && !source.has(normalize(words[i]))) return words[i];
  }
  return null;
}

export function namesAllowed(original: string, line: string): boolean { return namesOffending(original, line) === null; }

export function minimumLineFloor(original: string): number { return numberEntries(original).size; }
export function minimumLineLimit(original: string): number { return Math.max(Math.floor(countWords(original) * MINIMUM_RATIO), minimumLineFloor(original)); }

function nonCommon(text: string): string[] {
  return text.split(/\s+/).filter((word) => normalize(word) !== '' && !isCommon(word));
}

function overlapOffending(original: string, line: string): string | null {
  const lineWords = nonCommon(line);
  if (lineWords.length === 0) return nonCommon(original).length === 0 ? null : line.split(/\s+/)[0] ?? '';
  const source = original.split(/\s+/).filter((word) => normalize(word) !== '');
  const kept = lineWords.filter((word) => source.some((candidate) => fuzzyMatch(word, candidate)));
  if (kept.length * 2 >= lineWords.length) return null;
  return lineWords.find((word) => !source.some((candidate) => fuzzyMatch(word, candidate))) ?? lineWords[0];
}

export function overlapEnough(original: string, line: string): boolean { return overlapOffending(original, line) === null; }

export function sentenceAllowed(originalText: string, line: CatchUpLine): boolean { return sentenceFailure(originalText, line) === null; }

function sentenceFailure(originalText: string, line: CatchUpLine): CatchUpFailure | null {
  if (line.text.includes(';')) return fail('sentence', 'sentence: ' + line.id + " contains ';'", line.id, ';');
  const words = line.text.split(/\s+/).filter(Boolean);
  if (words.length < 8) return fail('sentence', 'sentence: ' + line.id + ' has ' + words.length + ' words (minimum 8)', line.id, String(words.length));
  const source = nonCommon(originalText);
  if (source.length === 0) return null;
  const kept = source.filter((word) => words.some((candidate) => fuzzyMatch(word, candidate)));
  if (kept.length / source.length >= 0.65) return null;
  const missing = source.find((word) => !words.some((candidate) => fuzzyMatch(word, candidate))) ?? source[0];
  return fail('sentence', 'sentence: ' + line.id + ' keeps ' + Math.round((kept.length / source.length) * 100) + '% of original words (needs 65%)', line.id, missing);
}

function fail(check: CatchUpCheck, message: string, pointId?: string, token?: string): CatchUpFailure { return { check, message, pointId, token }; }

export function checkStructure(candidate: CatchUpCandidate, ledger: Ledger, points: CatchUpPoint[]): CatchUpResult { return structureFailure(candidate, ledger, points)?.check ?? 'pass'; }

function structureFailure(candidate: CatchUpCandidate, ledger: Ledger, points: CatchUpPoint[]): CatchUpFailure | null {
  const ledgerById = new Map(ledger.points.map((point) => [point.id, point]));
  const eligible = new Map(points.map((point) => [point.id, point]));
  const seen = new Set<string>();
  for (const id of [...candidate.lines.map((line) => line.id), ...candidate.drops]) {
    if (seen.has(id)) return fail('duplicate', 'duplicate: ' + id, id, id);
    seen.add(id);
    const known = ledgerById.get(id);
    if (!known) return fail('unknown', 'unknown: ' + id, id, id);
    if (known.status === 'said') return fail('already-said', 'already-said: ' + id, id, id);
    if (!eligible.has(id)) return fail('unknown', 'unknown: ' + id, id, id);
  }
  for (const id of candidate.drops) if (eligible.get(id)?.must) return fail('drop', 'drop: ' + id, id, id);
  const kept = new Set(candidate.lines.map((line) => line.id));
  for (const point of points) if (point.must && !kept.has(point.id)) return fail('must-say', 'must-say: ' + point.id, point.id, point.id);
  return null;
}

export function inspectCatchUp(
  candidate: CatchUpCandidate,
  ledger: Ledger,
  points: CatchUpPoint[],
  budget: number,
): CatchUpFailure | null {
  const structure = structureFailure(candidate, ledger, points);
  if (structure) return structure;
  const byId = new Map(points.map((point) => [point.id, point]));
  const original = (id: string): string => byId.get(id)!.text;
  if (catchUpMode(budget) === 'minimum') {
    for (const line of candidate.lines) {
      const text = original(line.id);
      const lineWords = line.text.split(/\s+/).filter(Boolean);
      const floor = minimumLineFloor(text);
      const limit = minimumLineLimit(text);
      if (lineWords.length < floor) {
        const token = lineWords[lineWords.length - 1] ?? '';
        return fail('line-limit', 'line-limit: ' + line.id + " '" + token + "' (" + lineWords.length + ' words, needs at least ' + floor + ' for numbers)', line.id, token);
      }
      if (lineWords.length > limit) {
        const token = lineWords[limit] ?? String(lineWords.length);
        return fail('line-limit', 'line-limit: ' + line.id + " '" + token + "' (" + lineWords.length + ' words, limit ' + limit + ')', line.id, token);
      }
    }
  } else {
    const total = catchUpWords(candidate);
    if (total > budget) return fail('budget', 'budget: ' + total + ' words over ' + budget, undefined, String(total));
    if (total < budget * 0.6) return fail('budget', 'budget: ' + total + ' words under 60% of ' + budget, undefined, String(total));
  }
  for (const line of candidate.lines) {
    const limit = countWords(original(line.id));
    const lineWords = line.text.split(/\s+/).filter(Boolean);
    if (lineWords.length > limit) {
      const token = lineWords[limit] ?? String(lineWords.length);
      return fail('line-length', 'line-length: ' + line.id + " '" + token + "' (" + lineWords.length + ' words)', line.id, token);
    }
  }
  for (const line of candidate.lines) {
    const detail = numbersMatchDetail(original(line.id), line.text);
    if (!detail.ok) {
      const action = detail.kind === 'lost' ? 'lost' : 'added';
      return fail('numbers', 'numbers: ' + line.id + ' ' + action + " '" + detail.token + "'", line.id, detail.token);
    }
  }
  for (const line of candidate.lines) {
    const token = namesOffending(original(line.id), line.text);
    if (token !== null) return fail('names', 'names: ' + line.id + " added '" + token + "'", line.id, token);
  }
  for (const line of candidate.lines) {
    if (!hasNegation(original(line.id)) || hasNegation(line.text)) continue;
    const token = original(line.id).split(/\s+/).find(negationWord) ?? 'not';
    return fail('negation', 'negation: ' + line.id + " lost '" + token + "'", line.id, token);
  }
  for (const line of candidate.lines) {
    const token = overlapOffending(original(line.id), line.text);
    if (token !== null) return fail('coverage', 'coverage: ' + line.id + " '" + token + "'", line.id, token);
  }
  for (const line of candidate.lines) {
    const sentence = sentenceFailure(original(line.id), line);
    if (sentence) return sentence;
  }
  return null;
}

export function verifyCatchUp(candidate: CatchUpCandidate, ledger: Ledger, points: CatchUpPoint[], budget: number): CatchUpResult {
  return inspectCatchUp(candidate, ledger, points, budget)?.check ?? 'pass';
}

export function selectCatchUp(
  candidates: CatchUpCandidate[],
  ledger: Ledger,
  points: CatchUpPoint[],
  budget: number,
): { ok: true; candidate: CatchUpCandidate; words: number; failures: CatchUpFailure[] } | { ok: false; reasons: string[]; failures: CatchUpFailure[] } {
  let best: { candidate: CatchUpCandidate; words: number } | null = null;
  const reasons: string[] = [];
  const failures: CatchUpFailure[] = [];
  for (const candidate of candidates) {
    const failure = inspectCatchUp(candidate, ledger, points, budget);
    if (failure) { reasons.push(failure.check); failures.push(failure); continue; }
    const words = catchUpWords(candidate);
    if (!best || Math.abs(budget - words) < Math.abs(budget - best.words)) best = { candidate, words };
  }
  return best ? { ok: true, ...best, failures } : { ok: false, reasons, failures };
}