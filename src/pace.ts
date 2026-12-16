export const PACE_WINDOW_SEC = 20;
export const MIN_WORDS_FOR_PACE = 10;
export const MIN_SECONDS_FOR_PACE = 5;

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
    const windowStart = Math.max(this.speechStartSec, cutoff);
    const duration = elapsedSec - windowStart;
    if (duration <= 0) return null;
    const words = this.wordTimes.filter((time) => time >= windowStart).length;
    if (words === 0) return null;
    return (words / duration) * 60;
  }
}