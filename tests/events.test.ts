import { describe, expect, it } from 'vitest';
import { Session } from '../src/session';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('session events', () => {
  it('records a timestamped point said event', () => {
    const session = new Session([{ id: 'p1', text: 'alpha beta', must: true }], 60);
    session.hear(['alpha', 'beta']);
    expect(session.state.events).toHaveLength(1);
    expect(session.state.events[0]).toMatch(/^\d\d:\d\d:\d\d · point said p1: alpha beta$/);
  });

  it('keeps events newest first and records a shown bridge', async () => {
    const points = [
      { id: 'p1', text: 'alpha beta', must: true },
      { id: 'p2', text: 'gamma delta epsilon zeta eta', must: false },
      { id: 'p3', text: 'epsilon omega', must: true },
    ];
    const session = new Session(points, 60, {
      offScriptDelayMs: 0,
      cooldownMs: 0,
      bridgeFn: async () => ({
        text: 'So the detour brings us back to the plan.',
        model: 'm', ttftMs: 1, totalMs: 2, ok: true,
      }),
    });
    session.hear(['alpha', 'beta']);
    session.hear(['zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    session.addFinalSentence('The tangent went off topic.');
    await flush();
    expect(session.state.events.length).toBeGreaterThanOrEqual(2);
    expect(session.state.events[0]).toMatch(/^\d\d:\d\d:\d\d · bridge shown: So the detour/);
    expect(session.state.events.some((event) => event.includes('point said p1'))).toBe(true);
  });
});
