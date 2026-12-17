import { describe, expect, it } from 'vitest';
import { Session } from '../src/session';

const points = [
  { id: 'p1', text: 'alpha beta', must: true },
  { id: 'p2', text: 'gamma delta', must: false },
  { id: 'p3', text: 'epsilon omega', must: true },
  { id: 'p4', text: 'eta theta', must: false },
];

describe('Session final sentences', () => {
  it('credits coverage from final sentences when interim emission drops three words', () => {
    const session = new Session([
      { id: 'p1', text: 'alpha bravo charlie delta echo foxtrot golf hotel india juliet', must: true },
    ], 600);
    session.hear(['alpha', 'bravo', 'charlie', 'delta', 'echo']);
    expect(session.state.ledger.points[0].status).toBe('pending');
    expect(session.state.transcript).toEqual([]);
    session.addFinalSentence('alpha bravo charlie delta echo foxtrot golf hotel.');
    expect(session.state.ledger.points[0].credited).toBe(true);
    expect(session.state.transcript).toEqual(['alpha bravo charlie delta echo foxtrot golf hotel.']);
  });

  it('shows final sentences in the transcript while the ledger keeps the last three', () => {
    const session = new Session(points, 60);
    session.hear(['one.', 'two.', 'three.', 'four.']);
    expect(session.state.transcript).toEqual([]);
    expect(session.state.ledger.spoken).toEqual(['two.', 'three.', 'four.']);
    session.addFinalSentence('one. two. three. four.');
    expect(session.state.transcript).toEqual(['one.', 'two.', 'three.', 'four.']);
  });

  it('does not pre-credit a later point from a final sentence while still in point 1', () => {
    const session = new Session([
      { id: 'p1', text: 'alpha beta', must: true },
      { id: 'p2', text: 'gamma delta', must: true },
    ], 600);
    session.addFinalSentence('gamma delta.');
    expect(session.state.ledger.state).toBe('ON_SCRIPT');
    expect(session.state.missed).toEqual([]);
    expect(session.state.ledger.points[1].credited).toBe(false);
    expect(session.state.ledger.points[1].status).toBe('pending');
  });
});
