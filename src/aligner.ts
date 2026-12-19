import type { Point } from './ledger.ts';
import { canonicalizeWords, numberKey } from './numbers.ts';

export const WINDOW = 40;
export const UNMATCHED_LIMIT = 4;
export const CONFIRMATIONS = 2;
export const CONFIRMATION_WINDOW = 3;

// Common words match almost anywhere, so they may confirm progress inside the
// current point but must never move the speaker across a point boundary.
const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'so', 'of', 'to', 'in', 'on', 'at',
  'for', 'with', 'by', 'from', 'we', 'you', 'i', 'it', 'they', 'he', 'she',
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'that', 'this', 'these',
  'those', 'our', 'your', 'my', 'their', 'his', 'her', 'its', 'as', 'not',
  'no', 'yes', 'do', 'does', 'did', 'have', 'has', 'had', 'will', 'would',
  'can', 'could', 'should', 'may', 'might', 'than', 'then', 'there', 'here',
  'if', 'when', 'what', 'which', 'who', 'how',
]);

export interface ScriptWord {
  word: string;
  pointId: string;
}

export interface AlignState {
  position: number;
  unmatched: number;
  recent: Array<number | null>;
  matched: number[];
}

export type AlignEvent = 'ON_SCRIPT' | 'OFF_SCRIPT' | 'SKIPPED';

export interface AlignOutcome {
  state: AlignState;
  event: AlignEvent;
  position: number;
  skipped: string[];
  missed: string[];
}

export interface AlignOptions {
  stayInPoint?: string;
}

export function initialAlignState(): AlignState {
  return { position: 0, unmatched: 0, recent: [], matched: [] };
}

export function buildScript(points: Point[], includeDropped = false): ScriptWord[] {
  const words: ScriptWord[] = [];
  for (const point of points) {
    if (point.status !== 'pending' && !(includeDropped && point.status === 'dropped')) {
      continue;
    }
    for (const word of canonicalizeWords(point.text.split(/\s+/).filter(Boolean))) {
      words.push({ word, pointId: point.id });
    }
  }
  return words;
}

export function normalize(word: string): string {
  return word.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function editDistance(a: string, b: string): number {
  const previous: number[] = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current: number[] = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current.push(Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost));
    }
    previous.splice(0, previous.length, ...current);
  }
  return previous[b.length];
}

export function isCommon(word: string): boolean {
  return STOPWORDS.has(normalize(word));
}

export function fuzzyMatch(heard: string, scriptWord: string): boolean {
  const a = normalize(heard);
  const b = normalize(scriptWord);
  if (a === '' || b === '') {
    return false;
  }
  if (a === b) {
    return true;
  }
  const keyA = numberKey(heard);
  const keyB = numberKey(scriptWord);
  if (keyA !== null && keyB !== null) {
    if (keyA === keyB) {
      return true;
    }
    const shorter = a.length <= b.length ? a : b;
    const longer = a.length <= b.length ? b : a;
    return shorter.length >= 3 && longer.startsWith(shorter) && longer.length - shorter.length <= 8;
  }
  const limit = Math.max(a.length, b.length) <= 5 ? 1 : 2;
  if (Math.abs(a.length - b.length) <= limit && editDistance(a, b) <= limit) {
    return true;
  }
  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  return shorter.length >= 3 && longer.startsWith(shorter) && longer.length - shorter.length <= 8;
}

function scriptKeys(script: ScriptWord[]): Array<{ pointId: string; occurrence: number }> {
  const counts = new Map<string, number>();
  return script.map((entry) => {
    const occurrence = counts.get(entry.pointId) ?? 0;
    counts.set(entry.pointId, occurrence + 1);
    return { pointId: entry.pointId, occurrence };
  });
}

export function reanchorAlign(
  next: ScriptWord[],
  previous: ScriptWord[],
  state: AlignState,
  currentPointId?: string,
): AlignState {
  if (next.length === 0) return initialAlignState();
  const previousKeys = scriptKeys(previous);
  const nextKeys = scriptKeys(next);
  const nextIndex = new Map<string, number>();
  nextKeys.forEach((key, index) => nextIndex.set(key.pointId + ':' + key.occurrence, index));
  const mapIndex = (index: number): number | undefined => {
    const key = previousKeys[index];
    if (!key) return undefined;
    return nextIndex.get(key.pointId + ':' + key.occurrence);
  };
  const anchorId = currentPointId ?? previous[state.position]?.pointId ?? previous[state.position - 1]?.pointId;
  let anchorStart = next.findIndex((entry) => entry.pointId === anchorId);
  if (anchorStart < 0) anchorStart = 0;
  let anchorLength = 0;
  for (let index = anchorStart; index < next.length && next[index].pointId === anchorId; index += 1) {
    anchorLength += 1;
  }
  const previousStart = previous.findIndex((entry) => entry.pointId === anchorId);
  let previousLength = 0;
  if (previousStart >= 0) {
    for (let index = previousStart; index < previous.length && previous[index].pointId === anchorId; index += 1) {
      previousLength += 1;
    }
  }
  const offset = previousStart >= 0 && state.position >= previousStart
    ? Math.max(0, Math.min(previousLength, state.position - previousStart))
    : 0;
  const position = anchorStart + Math.min(anchorLength, offset);
  const recent = state.recent.map((index) => (index === null ? null : mapIndex(index) ?? null));
  const matched = state.matched
    .map(mapIndex)
    .filter((index): index is number => index !== undefined)
    .sort((a, b) => a - b);
  return { position, unmatched: state.unmatched, recent, matched };
}

export function alignWord(
  state: AlignState,
  incoming: string,
  script: ScriptWord[],
  options: AlignOptions = {},
): AlignOutcome {
  const word = normalize(incoming);
  if (!word) {
    return {
      state,
      event: state.unmatched >= UNMATCHED_LIMIT ? 'OFF_SCRIPT' : 'ON_SCRIPT',
      position: state.position,
      skipped: [],
      missed: [],
    };
  }
  const common = isCommon(word);
  const wasOff = state.unmatched >= UNMATCHED_LIMIT;
  const offEvent = (unmatched: number): AlignEvent => (unmatched >= UNMATCHED_LIMIT ? 'OFF_SCRIPT' : 'ON_SCRIPT');

  let searchStart = state.position;
  let windowEnd = Math.min(script.length, state.position + WINDOW);
  let here = script[state.position]?.pointId;
  if (options.stayInPoint) {
    const first = script.findIndex((entry) => entry.pointId === options.stayInPoint);
    if (first >= 0) {
      let end = first;
      while (end < script.length && script[end].pointId === options.stayInPoint) end += 1;
      if (searchStart < first || searchStart >= end) searchStart = first;
      windowEnd = Math.min(end, searchStart + WINDOW);
      here = options.stayInPoint;
    }
  }
  const allowed = (i: number): boolean => !STOPWORDS.has(word) || script[i].pointId === here;
  let found = -1;
  for (let i = searchStart; i < windowEnd; i += 1) {
    if (allowed(i) && normalize(script[i].word) === word) {
      found = i;
      break;
    }
  }
  if (found === -1) {
    for (let i = searchStart; i < windowEnd; i += 1) {
      if (allowed(i) && fuzzyMatch(word, script[i].word)) {
        found = i;
        break;
      }
    }
  }

  if (found === -1) {
    const unmatched = common ? state.unmatched : state.unmatched + 1;
    const recent = [...state.recent, null].slice(-CONFIRMATION_WINDOW);
    return {
      state: { position: searchStart, unmatched, recent, matched: state.matched },
      event: offEvent(unmatched),
      position: searchStart,
      skipped: [],
      missed: [],
    };
  }

  const recent = [...state.recent, found].slice(-CONFIRMATION_WINDOW);
  const matched = state.matched.includes(found) ? state.matched : [...state.matched, found].sort((a, b) => a - b);
  const hits = recent.filter((index): index is number => index !== null);
  const lastTwo = hits.slice(-2);
  const hasContent = lastTwo.some((index) => !isCommon(script[index].word));
  const inOrder = lastTwo.length === CONFIRMATIONS && lastTwo[1] === lastTwo[0] + 1 && hasContent;
  if (!inOrder) {
    const unmatched = wasOff ? state.unmatched : (common ? state.unmatched : 0);
    return {
      state: { position: searchStart, unmatched, recent, matched },
      event: offEvent(unmatched),
      position: searchStart,
      skipped: [],
      missed: [],
    };
  }

  const last = hits[hits.length - 1];
  const there = script[last].pointId;
  const crossesPoint = here !== undefined && there !== here;
  if (crossesPoint && !lastTwo.every((index) => !isCommon(script[index].word))) {
    const unmatched = wasOff ? state.unmatched : (common ? state.unmatched : 0);
    return {
      state: { position: searchStart, unmatched, recent: [], matched: state.matched },
      event: offEvent(unmatched),
      position: searchStart,
      skipped: [],
      missed: [],
    };
  }
  const position = last + 1;
  const matchedSet = new Set(matched);
  const missed: string[] = [];
  for (let i = searchStart; i < position - 1; i += 1) {
    if (!matchedSet.has(i)) {
      missed.push(script[i].word);
    }
  }

  const next: AlignState = { position, unmatched: 0, recent: [last], matched };

  if (crossesPoint) {
    const confirmedLater = lastTwo.some(
      (index) => script[index].pointId === there && !isCommon(script[index].word),
    );
    const skipped: string[] = [];
    for (let i = searchStart; i < last; i += 1) {
      const id = script[i].pointId;
      if (id !== there && !skipped.includes(id)) {
        skipped.push(id);
      }
    }
    return { state: next, event: 'SKIPPED', position, skipped, missed: confirmedLater ? missed : [] };
  }

  return { state: next, event: 'ON_SCRIPT', position, skipped: [], missed };
}
