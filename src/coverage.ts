import { fuzzyMatch, isCommon, normalize, type ScriptWord } from './aligner.ts';
import type { Ledger } from './ledger.ts';

export const CREDIT_THRESHOLD = 0.7;
export const LAST_WORDS_WINDOW = 3;
export const LAST_WORDS_NEEDED = 2;

export interface Completion {
  credited: string[];
  finished: string[];
  missing: string[];
  said: string[];
}

export class Coverage {
  private byPoint = new Map<string, number[]>();
  private covered = new Set<number>();
  private script: ScriptWord[];

  constructor(script: ScriptWord[]) {
    this.script = script;
    script.forEach((word, index) => {
      const list = this.byPoint.get(word.pointId) ?? [];
      list.push(index);
      this.byPoint.set(word.pointId, list);
    });
  }

  snapshot(): Map<string, string[]> {
    const result = new Map<string, string[]>();
    for (const [pointId, indices] of this.byPoint) {
      const words = indices.filter((index) => this.covered.has(index)).map((index) => this.script[index].word);
      if (words.length > 0) result.set(pointId, words);
    }
    return result;
  }

  restore(snapshot: Map<string, string[]>): void {
    for (const [pointId, words] of snapshot) {
      for (const word of words) this.observe(pointId, word);
    }
  }

  started(pointId: string): boolean {
    const indices = this.byPoint.get(pointId) ?? [];
    return indices.some((index) => this.covered.has(index));
  }

  coveredCount(pointId: string): number {
    const indices = this.byPoint.get(pointId) ?? [];
    return indices.filter((index) => this.covered.has(index)).length;
  }

  wordCount(pointId: string): number {
    return (this.byPoint.get(pointId) ?? []).length;
  }

  clone(): Coverage {
    const copy = new Coverage(this.script);
    copy.covered = new Set(this.covered);
    return copy;
  }

  observe(pointId: string | undefined, word: string): void {
    if (!pointId) return;
    const heard = normalize(word);
    if (!heard) return;
    const indices = this.byPoint.get(pointId) ?? [];
    for (const index of indices) {
      if (this.covered.has(index)) continue;
      const scriptWord = this.script[index].word;
      const matched = isCommon(word)
        ? normalize(scriptWord) === heard
        : fuzzyMatch(word, scriptWord);
      if (matched) {
        this.covered.add(index);
        break;
      }
    }
  }

  isCredited(pointId: string): boolean {
    const indices = this.byPoint.get(pointId) ?? [];
    if (indices.length === 0) return false;
    return this.coveredCount(pointId) / indices.length >= CREDIT_THRESHOLD;
  }

  lastThreeHeard(pointId: string): boolean {
    return this.lastWordsHeard(pointId, LAST_WORDS_WINDOW, LAST_WORDS_NEEDED);
  }

  lastWordsHeard(pointId: string, windowSize: number, needed = LAST_WORDS_NEEDED): boolean {
    const indices = this.byPoint.get(pointId) ?? [];
    const last = indices.slice(-windowSize);
    if (last.length === 0) return false;
    const required = Math.min(needed, last.length);
    return last.filter((index) => this.covered.has(index)).length >= required;
  }

  missing(pointId: string): string[] {
    const indices = this.byPoint.get(pointId) ?? [];
    return indices.filter((index) => !this.covered.has(index)).map((index) => this.script[index].word);
  }

  completion(ledger: Ledger): Completion {
    const active = ledger.points.filter((point) => point.status === 'pending' || point.status === 'dropped');
    const credited = active.filter((point) => this.isCredited(point.id)).map((point) => point.id);
    const finished = active.filter((point) => this.lastThreeHeard(point.id)).map((point) => point.id);
    const missing: string[] = [];
    for (const id of credited) {
      for (const word of this.missing(id)) {
        if (!missing.includes(word)) missing.push(word);
      }
    }
    return { credited, finished, missing, said: credited };
  }
}
