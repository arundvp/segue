import { describe, expect, it } from 'vitest';
import { Session } from '../src/session';
import { DEMO_POINTS } from '../src/ui-demo';

function readInOrder(session: Session, omitLastWord: boolean): string[] {
  const states: string[] = [];
  for (const point of DEMO_POINTS) {
    const words = point.text.split(/\s+/);
    const spoken = omitLastWord ? words.slice(0, -1) : words;
    for (const word of spoken) {
      session.hear([word]);
      session.tick(0.4);
      states.push(session.state.ledger.state);
    }
    session.addFinalSentence(point.text);
    states.push(session.state.ledger.state);
  }
  return states;
}

describe('skip events', () => {
  it('logs no skip when all five demo points are read in order', () => {
    const session = new Session(DEMO_POINTS, 180, { log: () => {} });
    expect(readInOrder(session, false)).not.toContain('SKIPPED');
    expect(session.state.ledger.points.every((point) => point.status === 'said')).toBe(true);
  });

  it('does not treat a missed final word followed by the next point as a skip', () => {
    const session = new Session(DEMO_POINTS, 180, { log: () => {} });
    expect(readInOrder(session, true)).not.toContain('SKIPPED');
  });

  it('still detects a real skip over a pending point', () => {
    const points = [
      { id: 'p1', text: 'alpha beta gamma delta', must: true },
      { id: 'p2', text: 'one two three four', must: false },
      { id: 'p3', text: 'red green blue yellow', must: true },
    ];
    const session = new Session(points, 600, { log: () => {} });
    session.hear(['alpha', 'beta', 'gamma', 'delta']);
    session.hear(['red', 'green']);
    expect(session.state.ledger.state).toBe('SKIPPED');
    expect(session.state.ledger.points[1].dropReason).toBe('skip');
  });
});
