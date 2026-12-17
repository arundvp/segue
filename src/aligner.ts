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

export function alignWord(
  state: AlignState,
  incoming: string,
  script: ScriptWord[],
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
  const offEvent = (unmatched: number): AlignEvent => (unmatched >= UNMATCHED_LIMIT ? 'OFF_SCRIPT' : 'ON_SCRIPT');

  const windowEnd = Math.min(script.length, state.position + WINDOW);
  const here = script[state.position]?.pointId;
  const allowed = (i: number): boolean => !STOPWORDS.has(word) || script[i].pointId === here;
  let found = -1;
  for (let i = state.position; i < windowEnd; i += 1) {
    if (allowed(i) && normalize(script[i].word) === word) {
      found = i;
      break;
    }
  }
  if (found === -1) {
    for (let i = state.position; i < windowEnd; i += 1) {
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
      state: { position: state.position, unmatched, recent, matched: state.matched },
      event: offEvent(unmatched),
      position: state.position,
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
    const unmatched = common ? state.unmatched : 0;
    return {
      state: { position: state.position, unmatched, recent, matched },
      event: offEvent(unmatched),
      position: state.position,
      skipped: [],
      missed: [],
    };
  }

  const last = hits[hits.length - 1];
  const position = last + 1;
  const matchedSet = new Set(matched);
  const missed: string[] = [];
  for (let i = state.position; i < position - 1; i += 1) {
    if (!matchedSet.has(i)) {
      missed.push(script[i].word);
    }
  }

  const there = script[last].pointId;
  const next: AlignState = { position, unmatched: 0, recent: [last], matched };

  if (here !== undefined && there !== here) {
    const confirmedLater = lastTwo.some(
      (index) => script[index].pointId === there && !isCommon(script[index].word),
    );
    const skipped: string[] = [];
    for (let i = state.position; i < last; i += 1) {
      const id = script[i].pointId;
      if (id !== there && !skipped.includes(id)) {
        skipped.push(id);
      }
    }
    return { state: next, event: 'SKIPPED', position, skipped, missed: confirmedLater ? missed : [] };
  }

  return { state: next, event: 'ON_SCRIPT', position, skipped: [], missed };
}
