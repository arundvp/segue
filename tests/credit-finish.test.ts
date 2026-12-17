import { describe, expect, it } from 'vitest';
import { Session } from '../src/session';
import { finishedSummary } from '../src/ui-format';

const word = (point: number, index: number) =>
  'p' + point + 'word' + String.fromCharCode(97 + Math.floor(index / 26)) + String.fromCharCode(97 + (index % 26));

const demoScript = [34, 30, 30, 28, 28].map((length, pointIndex) => ({
  id: 'p' + (pointIndex + 1),
  text: Array.from({ length }, (_, index) => word(pointIndex + 1, index)).join(' '),
  must: pointIndex === 0 || pointIndex === 3,
}));

describe('credited versus finished', () => {
  it('replays the five-point demo script without early finishes or pre-credit', () => {
    const session = new Session(demoScript, 180, { log: () => {} });
    const creditAt = new Map<string, number>();
    const finishAt = new Map<string, number>();
    const states: string[] = [];
    for (let pointIndex = 0; pointIndex < demoScript.length; pointIndex += 1) {
      const point = demoScript[pointIndex];
      const words = point.text.split(' ');
      for (let wordIndex = 0; wordIndex < words.length; wordIndex += 1) {
        session.hear([words[wordIndex]]);
        session.tick(0.4);
        const state = session.state;
        states.push(state.ledger.state);
        const entry = state.ledger.points[pointIndex];
        if (entry.credited && !creditAt.has(point.id)) creditAt.set(point.id, wordIndex + 1);
        if (entry.finished && !finishAt.has(point.id)) finishAt.set(point.id, wordIndex + 1);
        if (pointIndex === 3 && wordIndex + 1 < 19) {
          expect(entry.credited).toBe(false);
        }
      }
    }
    for (let pointIndex = 0; pointIndex < demoScript.length; pointIndex += 1) {
      const point = demoScript[pointIndex];
      const length = point.text.split(' ').length;
      expect(creditAt.get(point.id)).toBeGreaterThanOrEqual(Math.ceil(length * 0.7));
      expect(finishAt.get(point.id)).toBeGreaterThanOrEqual(length - 2);
    }
    expect(states).not.toContain('OFF_SCRIPT');
    expect(states).not.toContain('SKIPPED');
    expect(session.state.missed).toEqual([]);
    expect(session.state.ledger.points.every((point) => point.credited && point.finished)).toBe(true);
    expect(finishedSummary(session.state)).toBe('Finished · 5 of 5 points said · 2 must-say said');
  });

  it('credits a point at 70% while keeping it as Now until the last three words', () => {
    const session = new Session([
      { id: 'p1', text: 'one two three four five six seven eight nine ten', must: true },
      { id: 'p2', text: 'alpha bravo charlie delta echo foxtrot golf hotel india juliet', must: false },
    ], 180, { log: () => {} });
    session.hear(['one', 'two', 'three', 'four', 'five', 'six', 'seven']);
    expect(session.state.ledger.points[0].credited).toBe(true);
    expect(session.state.ledger.points[0].finished).toBe(false);
    expect(session.state.chips[0].state).toBe('said');
    expect(session.state.frozen[0]).toBe('one two three four five six seven eight nine ten');
    session.hear(['eight', 'nine']);
    expect(session.state.ledger.points[0].finished).toBe(true);
    expect(session.state.frozen[0]).toContain('alpha bravo');
  });

  it('finishes a credited point after 1.5 seconds of silence', () => {
    const session = new Session([
      { id: 'p1', text: 'one two three four five six seven eight nine ten', must: false },
      { id: 'p2', text: 'alpha bravo charlie delta echo foxtrot golf hotel india juliet', must: false },
    ], 180, { log: () => {} });
    session.hear(['one', 'two', 'three', 'four', 'five', 'six', 'seven']);
    expect(session.state.ledger.points[0].credited).toBe(true);
    expect(session.state.ledger.points[0].finished).toBe(false);
    session.tick(1.5);
    expect(session.state.ledger.points[0].finished).toBe(true);
    expect(session.state.frozen[0]).toContain('alpha bravo');
  });

  it('finishes the current point when the next point is confirmed by two non-common words', () => {
    const session = new Session([
      { id: 'p1', text: 'one two three four five six seven eight nine ten', must: false },
      { id: 'p2', text: 'alpha bravo charlie delta echo foxtrot golf hotel india juliet', must: false },
    ], 180, { log: () => {} });
    session.hear(['one', 'two', 'three', 'four', 'five', 'six', 'seven']);
    expect(session.state.ledger.points[0].finished).toBe(false);
    session.hear(['alpha', 'bravo']);
    expect(session.state.ledger.points[0].finished).toBe(true);
    expect(session.state.frozen[0]).toContain('alpha bravo');
  });
});
