import type { Point } from './ledger.ts';

export const WINDOW = 40;
export const UNMATCHED_LIMIT = 6;

export interface ScriptWord {
  word: string;
  pointId: string;
}

export interface AlignState {
  position: number;
  unmatched: number;
}

export type AlignEvent = 'ON_SCRIPT' | 'OFF_SCRIPT' | 'SKIPPED';

export interface AlignOutcome {
  state: AlignState;
  event: AlignEvent;
  position: number;
  skipped: string[];
}

export function initialAlignState(): AlignState {
  return { position: 0, unmatched: 0 };
}

export function buildScript(points: Point[]): ScriptWord[] {
  const words: ScriptWord[] = [];
  for (const point of points) {
    if (point.status !== 'pending') {
      continue;
    }
    for (const word of point.text.split(/\s+/)) {
      if (word) {
        words.push({ word, pointId: point.id });
      }
    }
  }
  return words;
}

function normalize(word: string): string {
  return word.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function alignWord(
  state: AlignState,
  incoming: string,
  script: ScriptWord[],
): AlignOutcome {
  const word = normalize(incoming);
  if (!word) {
    return { state, event: 'ON_SCRIPT', position: state.position, skipped: [] };
  }

  const windowEnd = Math.min(script.length, state.position + WINDOW);
  let found = -1;
  for (let i = state.position; i < windowEnd; i++) {
    if (normalize(script[i].word) === word) {
      found = i;
      break;
    }
  }

  if (found === -1) {
    const unmatched = state.unmatched + 1;
    return {
      state: { position: state.position, unmatched },
      event: unmatched >= UNMATCHED_LIMIT ? 'OFF_SCRIPT' : 'ON_SCRIPT',
      position: state.position,
      skipped: [],
    };
  }

  const position = found + 1;
  const next: AlignState = { position, unmatched: 0 };
  const here = script[state.position]?.pointId;
  const there = script[found].pointId;

  if (here !== undefined && here !== there) {
    const skipped: string[] = [];
    for (let i = state.position; i < found; i++) {
      const id = script[i].pointId;
      if (id !== there && !skipped.includes(id)) {
        skipped.push(id);
      }
    }
    return { state: next, event: 'SKIPPED', position, skipped };
  }

  return { state: next, event: 'ON_SCRIPT', position, skipped: [] };
}
