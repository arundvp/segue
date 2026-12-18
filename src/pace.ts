export const PACE_WINDOW_SEC = 20;
export const MIN_WORDS_FOR_PACE = 10;
export const MIN_SECONDS_FOR_PACE = 5;
export const MAX_PACE_GAP_SEC = 2;

export class PaceTracker {
  private speechStartSec: number | null = null;
  private wordTimes: number[] = [];
  private totalWords = 0;

  record(count: number, elapsedSec: number): void {
    if (count <= 0) return;
    if (this.speechStartSec === null) this.speechStartSec = elapsedSec;
    for (let index = 0; index < count; index += 1) {
      this.wordTimes.push(elapsedSec);
    }
    this.totalWords += count;
  }

  measure(elapsedSec: number): number | null {
    if (this.speechStartSec === null || this.totalWords < MIN_WORDS_FOR_PACE) return null;
    if (elapsedSec - this.speechStartSec < MIN_SECONDS_FOR_PACE) return null;
    const cutoff = elapsedSec - PACE_WINDOW_SEC;
    this.wordTimes = this.wordTimes.filter((time) => time >= cutoff);
    if (this.wordTimes.length === 0) return null;
    const gaps: number[] = [];
    for (let index = 1; index < this.wordTimes.length; index += 1) {
      const gap = this.wordTimes[index] - this.wordTimes[index - 1];
      if (gap > 0) gaps.push(Math.min(gap, MAX_PACE_GAP_SEC));
    }
    if (gaps.length === 0) return null;
    const sorted = [...gaps].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    const typicalGap = sorted.length % 2 === 0
      ? (sorted[middle - 1] + sorted[middle]) / 2
      : sorted[middle];
    const speakingSec = gaps.reduce((total, gap) => total + gap, 0) + typicalGap;
    if (speakingSec <= 0) return null;
    return (this.wordTimes.length / speakingSec) * 60;
  }
}
