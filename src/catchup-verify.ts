import { countWords, type Ledger } from './ledger.ts';
import { fuzzyMatch, isCommon, normalize } from './aligner.ts';
import { canonicalizeWords, numberKey } from './numbers.ts';

export interface CatchUpPoint { id: string; text: string; must: boolean; words: number; cap?: number; }
export interface CatchUpLine { id: string; text: string; }
export interface CatchUpCandidate { lines: CatchUpLine[]; drops: string[]; }
export type CatchUpCheck = 'unknown' | 'already-said' | 'duplicate' | 'drop' | 'must-say' | 'missing' | 'budget' | 'line-limit' | 'line-length' | 'numbers' | 'names' | 'negation' | 'coverage' | 'sentence';
export type CatchUpResult = 'pass' | CatchUpCheck;
export interface CatchUpFailure { check: CatchUpCheck; pointId?: string; token?: string; message: string; }
export const MINIMUM_BUDGET = 10;
export const MINIMUM_RATIO = 0.6;
export const MIN_SENTENCE_WORDS = 8;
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
export function minimumLineLimit(original: string): number { return Math.max(Math.ceil(countWords(original) * MINIMUM_RATIO), minimumLineFloor(original)); }

export function catchUpLineCap(originalText: string, originalWords: number, budget: number, totalWords: number): number {
  if (originalWords <= 0) return 0;
  const proportional = totalWords > 0 ? Math.floor((originalWords * budget) / totalWords) : originalWords;
  const floor = Math.max(Math.ceil(originalWords * MINIMUM_RATIO), minimumLineFloor(originalText));
  return Math.min(originalWords, Math.max(proportional, floor));
}

export function catchUpCapFor(point: CatchUpPoint, points: CatchUpPoint[], budget: number): number {
  if (point.cap !== undefined) return point.cap;
  const total = points.reduce((sum, candidate) => sum + (candidate.words || countWords(candidate.text)), 0);
  const words = point.words || countWords(point.text);
  return catchUpLineCap(point.text, words, budget, total);
}

export function withCatchUpCaps(points: CatchUpPoint[], budget: number): CatchUpPoint[] {
  const total = points.reduce((sum, point) => sum + (point.words || countWords(point.text)), 0);
  return points.map((point) => {
    const words = point.words || countWords(point.text);
    return { ...point, words, cap: point.cap ?? catchUpLineCap(point.text, words, budget, total) };
  });
}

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
  if (words.length < MIN_SENTENCE_WORDS) {
    return fail('sentence', 'sentence: ' + line.id + ' has ' + words.length + ' words (minimum ' + MIN_SENTENCE_WORDS + ')', line.id, String(words.length));
  }
  const source = nonCommon(originalText);
  if (source.length === 0) return null;
  const kept = source.filter((word) => words.some((candidate) => fuzzyMatch(word, candidate)));
  if (kept.length / source.length >= 0.65) return null;
  const missing = source.find((word) => !words.some((candidate) => fuzzyMatch(word, candidate))) ?? source[0];
  return fail('sentence', 'sentence: ' + line.id + ' keeps ' + Math.round((kept.length / source.length) * 100) + '% of original words (needs 65%)', line.id, missing);
}

function fail(check: CatchUpCheck, message: string, pointId?: string, token?: string): CatchUpFailure { return { check, message, pointId, token }; }

function capFailure(point: CatchUpPoint, line: CatchUpLine, budget: number, points: CatchUpPoint[]): CatchUpFailure | null {
  const cap = catchUpCapFor(point, points, budget);
  const lineWords = countWords(line.text);
  if (lineWords <= cap) return null;
  return fail('budget', 'budget: ' + line.id + ' has ' + lineWords + ' words, cap is ' + cap, line.id, String(lineWords));
}

function lineLengthFailure(point: CatchUpPoint, line: CatchUpLine): CatchUpFailure | null {
  const limit = point.words || countWords(point.text);
  const lineWords = countWords(line.text);
  if (lineWords <= limit) return null;
  const token = line.text.split(/\s+/).filter(Boolean)[limit] ?? String(lineWords);
  return fail('line-length', 'line-length: ' + line.id + " '" + token + "' (" + lineWords + ' words)', line.id, token);
}

function numbersFailure(point: CatchUpPoint, line: CatchUpLine): CatchUpFailure | null {
  const detail = numbersMatchDetail(point.text, line.text);
  if (detail.ok) return null;
  const action = detail.kind === 'lost' ? 'lost' : 'added';
  return fail('numbers', 'numbers: ' + line.id + ' ' + action + " '" + detail.token + "'", line.id, detail.token);
}

function namesFailure(point: CatchUpPoint, line: CatchUpLine): CatchUpFailure | null {
  const token = namesOffending(point.text, line.text);
  if (token === null) return null;
  return fail('names', 'names: ' + line.id + " added '" + token + "'", line.id, token);
}

function negationFailure(point: CatchUpPoint, line: CatchUpLine): CatchUpFailure | null {
  if (!hasNegation(point.text) || hasNegation(line.text)) return null;
  const token = point.text.split(/\s+/).find(negationWord) ?? 'not';
  return fail('negation', 'negation: ' + line.id + " lost '" + token + "'", line.id, token);
}

function coverageFailure(point: CatchUpPoint, line: CatchUpLine): CatchUpFailure | null {
  const token = overlapOffending(point.text, line.text);
  if (token === null) return null;
  return fail('coverage', 'coverage: ' + line.id + " '" + token + "'", line.id, token);
}

export function inspectCatchUpLine(
  point: CatchUpPoint,
  line: CatchUpLine,
  budget: number,
  points: CatchUpPoint[] = [point],
): CatchUpFailure | null {
  return capFailure(point, line, budget, points)
    ?? lineLengthFailure(point, line)
    ?? numbersFailure(point, line)
    ?? namesFailure(point, line)
    ?? negationFailure(point, line)
    ?? coverageFailure(point, line)
    ?? sentenceFailure(point.text, line);
}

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
  for (const line of candidate.lines) {
    const failure = capFailure(byId.get(line.id)!, line, budget, points);
    if (failure) return failure;
  }
  for (const line of candidate.lines) {
    const failure = lineLengthFailure(byId.get(line.id)!, line);
    if (failure) return failure;
  }
  for (const line of candidate.lines) {
    const failure = numbersFailure(byId.get(line.id)!, line);
    if (failure) return failure;
  }
  for (const line of candidate.lines) {
    const failure = namesFailure(byId.get(line.id)!, line);
    if (failure) return failure;
  }
  for (const line of candidate.lines) {
    const failure = negationFailure(byId.get(line.id)!, line);
    if (failure) return failure;
  }
  for (const line of candidate.lines) {
    const failure = coverageFailure(byId.get(line.id)!, line);
    if (failure) return failure;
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

export interface CatchUpCandidateEvaluation {
  passing: CatchUpLine[];
  failures: CatchUpFailure[];
  returnedLines: number;
}

export function evaluateCatchUpCandidate(
  candidate: CatchUpCandidate,
  ledger: Ledger,
  points: CatchUpPoint[],
  budget: number,
): CatchUpCandidateEvaluation {
  const byId = new Map(points.map((point) => [point.id, point]));
  const ledgerById = new Map(ledger.points.map((point) => [point.id, point]));
  const seen = new Set<string>();
  const passing: CatchUpLine[] = [];
  const failures: CatchUpFailure[] = [];
  for (const line of candidate.lines) {
    const point = byId.get(line.id);
    if (!point) {
      failures.push(fail('unknown', 'unknown: ' + line.id, line.id, line.id));
      continue;
    }
    if (seen.has(line.id)) {
      failures.push(fail('duplicate', 'duplicate: ' + line.id, line.id, line.id));
      continue;
    }
    seen.add(line.id);
    const known = ledgerById.get(line.id);
    if (known?.status === 'said') {
      failures.push(fail('already-said', 'already-said: ' + line.id, line.id, line.id));
      continue;
    }
    const failure = inspectCatchUpLine(point, line, budget, points);
    if (failure) failures.push(failure);
    else passing.push(line);
  }
  for (const id of candidate.drops) {
    const point = byId.get(id);
    if (!point) {
      failures.push(fail('unknown', 'unknown: ' + id, id, id));
    } else if (point.must) {
      failures.push(fail('drop', 'drop: ' + id, id, id));
    }
  }
  for (const point of points) {
    if (point.must && !seen.has(point.id)) {
      failures.push(fail('must-say', 'must-say: ' + point.id, point.id, point.id));
    }
  }
  return { passing, failures, returnedLines: candidate.lines.length };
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
