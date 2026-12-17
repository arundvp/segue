import { describe, expect, it } from 'vitest';
import { Session } from '../src/session';

const bridgePoints = [
  { id: 'p1', text: 'alpha beta', must: true },
  { id: 'p2', text: 'gamma delta epsilon zeta eta', must: false },
  { id: 'p3', text: 'epsilon omega', must: true },
  { id: 'p4', text: 'eta theta', must: false },
];

const quick = { offScriptDelayMs: 0, cooldownMs: 0 };

describe('Session bridge', () => {
  it('asks for one bridge sentence after drifting off script', async () => {
    const session = new Session(bridgePoints, 60, {
      ...quick,
      bridgeFn: async () => ({
        text: 'So the detour brings us back to the plan.',
        model: 'bridge-model',
        ttftMs: 4,
        totalMs: 6,
        ok: true,
      }),
    });
    session.hear(['alpha', 'beta']);
    session.hear(['zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(session.state.bridge).toContain('detour');
    expect(session.state.model).toBe('bridge-model');
  });

  it('clears the bridge and stops asking once every point is covered', async () => {
    const session = new Session([{ id: 'p1', text: 'alpha beta gamma delta epsilon', must: true }], 60, {
      ...quick,
      bridgeFn: async () => ({ text: 'So the detour brings us back.', model: 'm', ttftMs: 1, totalMs: 2, ok: true }),
    });
    session.hear(['zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(session.state.bridge).toContain('detour');
    session.hear(['alpha', 'beta', 'gamma', 'delta', 'epsilon']);
    expect(session.state.bridge).toBe('');
    expect(session.state.ledger.points[0].status).toBe('said');
  });

  it('skips the bridge when the next point has fewer than five words', async () => {
    let called = false;
    const session = new Session([{ id: 'p1', text: 'Hi Arun!!', must: true }], 60, {
      ...quick,
      bridgeFn: async () => { called = true; return { text: 'Bridge.', model: 'm', ttftMs: 1, totalMs: 2, ok: true }; },
    });
    session.hear(['zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(called).toBe(false);
    expect(session.state.bridge).toBe('');
  });

  it('sends only finalized sentences to the bridge model', async () => {
    let seen: string[] = [];
    const session = new Session(bridgePoints, 60, {
      ...quick,
      bridgeFn: async (input) => { seen = input.spoken; return { text: 'So the detour brings us back.', model: 'm', ttftMs: 1, totalMs: 2, ok: true }; },
    });
    session.addFinalSentence('The tangent was finalized. Another final sentence.');
    session.hear(['alpha', 'beta']);
    session.hear(['zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(seen).toEqual(['The tangent was finalized.', 'Another final sentence.']);
  });

  it('rejects a bridge that repeats the next point', async () => {
    const session = new Session(bridgePoints, 60, {
      ...quick,
      bridgeFn: async () => ({
        text: 'So the detour brings us back to gamma delta epsilon zeta eta.',
        model: 'bridge-model',
        ttftMs: 4,
        totalMs: 6,
        ok: true,
      }),
    });
    session.hear(['alpha', 'beta']);
    session.hear(['zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(session.state.bridge).toBe('');
    expect(session.state.error).toBe('');
    expect(session.state.events.some((event) => event.includes('bridge skipped: repeats the next point'))).toBe(true);
  });
});
