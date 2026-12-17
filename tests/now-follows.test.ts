import { describe, expect, it } from 'vitest';
import { Session } from '../src/session';
import { currentLine } from '../src/ui-format';

const points = [
  { id: 'p1', text: 'alpha beta gamma delta', must: true },
  { id: 'p2', text: 'one two three four', must: false },
  { id: 'p3', text: 'red green blue yellow orange violet', must: true },
  { id: 'p4', text: 'six seven eight nine', must: false },
];

describe('Now follows the speaker', () => {
  it('moves point 3 into Now and drops the skipped optional point within one sentence', () => {
    const session = new Session(points, 600, { offScriptDelayMs: 0, cooldownMs: 0, log: () => {} });
    session.hear(['alpha', 'beta', 'gamma', 'delta']);
    expect(currentLine(session.state)).toBe(points[1].text);

    session.hear(['red', 'green']);
    const state = session.state;
    expect(currentLine(state)).toBe(points[2].text);
    expect(state.frozen).toEqual([points[2].text, points[3].text]);
    expect(state.planned.some((line) => line.id === 'p2')).toBe(false);
    expect(state.ledger.points[1].status).toBe('dropped');
    expect(state.ledger.points[1].dropReason).toBe('skip');
  });
});
