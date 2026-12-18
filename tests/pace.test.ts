import { describe, expect, it } from 'vitest';
import { MAX_PACE_GAP_SEC, PaceTracker } from '../src/pace';

describe('speaking pace', () => {
  it('measures steady speech without counting trailing silence', () => {
    const tracker = new PaceTracker();
    for (let index = 0; index < 20; index += 1) tracker.record(1, index * 0.4);
    expect(tracker.measure(7.6)).toBeCloseTo(150, 5);
    expect(tracker.measure(19.6)).toBeCloseTo(150, 5);
  });

  it('caps a long gap between heard words at two seconds', () => {
    const tracker = new PaceTracker();
    tracker.record(10, 0);
    tracker.record(10, 6);
    expect(tracker.measure(6)).toBeCloseTo(300, 5);
    expect(MAX_PACE_GAP_SEC).toBe(2);
  });

  it('keeps the previous pace after the rolling window empties during a long pause', () => {
    const tracker = new PaceTracker();
    for (let index = 0; index < 14; index += 1) tracker.record(1, index * 0.4);
    expect(tracker.measure(5.2)).toBeCloseTo(150, 5);
    expect(tracker.measure(25)).toBeNull();
  });
});
