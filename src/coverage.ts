import { fuzzyMatch, isCommon, normalize, type ScriptWord } from './aligner.ts';
import type { Ledger } from './ledger.ts';

export interface Completion {
  said: string[];
  missing: string[];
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
    for (const words of snapshot.values()) {
      for (const word of words) this.observe(word);
    }
  }

  started(pointId: string): boolean {
    const indices = this.byPoint.get(pointId) ?? [];
    return indices.some((index) => this.covered.has(index));
  }

  observe(word: string): void {
    const heard = normalize(word);
    if (!heard) return;
    for (const indices of this.byPoint.values()) {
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
  }

  completion(ledger: Ledger, _alignMatched: number[] = []): Completion {
    const said: string[] = [];
    const missing: string[] = [];
    const matched = (index: number): boolean => this.covered.has(index);
    const active = ledger.points.filter((point) => point.status === 'pending' || point.status === 'dropped');
    for (const point of active) {
      const indices = this.byPoint.get(point.id) ?? [];
      if (indices.length === 0) continue;
      const content = indices.filter((index) => !isCommon(this.script[index].word));
      const pool = content.length > 0 ? content : indices;
      const hits = pool.filter(matched).length;
      if (pool.length > 0 && hits / pool.length >= 0.6) {
        said.push(point.id);
        for (const index of indices) {
          if (!matched(index) && !missing.includes(this.script[index].word)) {
            missing.push(this.script[index].word);
          }
        }
      }
    }
    return { said, missing };
  }
}
