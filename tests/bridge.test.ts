import { describe, expect, it } from 'vitest';
import { Session } from '../src/session';
import type { CatchUpReply } from '../src/planner';
import { plainActivity } from '../src/ui-format';

const bridgePoints = [
  { id: 'p1', text: 'alpha beta', must: true },
  { id: 'p2', text: 'gamma delta epsilon zeta eta', must: false },
  { id: 'p3', text: 'epsilon omega', must: true },
  { id: 'p4', text: 'eta theta', must: false },
];

const quick = { offScriptDelayMs: 0, cooldownMs: 0 };
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const bridgeOutcome = {
  text: 'So the detour brings us back to the plan.',
  model: 'bridge-model',
  ttftMs: 4,
  totalMs: 6,
  ok: true,
};
const tangent = ['zebra', 'mountain', 'coffee', 'window', 'planet', 'orange'];

describe('Session bridge', () => {
  it('asks for one bridge sentence after drifting off script with a finalized tangent sentence', async () => {
    const session = new Session(bridgePoints, 60, {
      ...quick,
      bridgeFn: async () => bridgeOutcome,
    });
    session.hear(['alpha', 'beta']);
    session.hear(tangent);
    session.addFinalSentence('The tangent went off topic.');
    await flush();
    expect(session.state.bridge).toContain('detour');
    expect(session.state.model).toBe('bridge-model');
  });

  it('keeps a finalized tangent sentence that arrives just before its words', async () => {
    const session = new Session(bridgePoints, 60, {
      ...quick,
      bridgeFn: async () => bridgeOutcome,
    });
    session.hear(['alpha', 'beta']);
    session.addFinalSentence('zebra mountain coffee window planet orange.');
    session.hear(tangent);
    await flush();
    expect(session.state.bridge).toContain('detour');
  });

  it('clears the bridge and stops asking once every point is covered', async () => {
    const session = new Session([
      { id: 'p1', text: 'alpha beta gamma delta epsilon', must: true },
      { id: 'p2', text: 'zeta eta theta iota kappa', must: true },
    ], 60, {
      ...quick,
      bridgeFn: async () => ({ ...bridgeOutcome, text: 'So the detour brings us back.' }),
    });
    session.hear(tangent);
    session.addFinalSentence('The tangent went off topic.');
    await flush();
    expect(session.state.bridge).toContain('detour');
    session.hear(['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota', 'kappa']);
    expect(session.state.bridge).toBe('');
    expect(session.state.ledger.points[0].status).toBe('said');
    expect(session.state.ledger.points[1].status).toBe('said');
  });

  it('skips the bridge when the next point has fewer than five words', async () => {
    let called = false;
    const session = new Session([{ id: 'p1', text: 'Hi Arun!!', must: true }], 60, {
      ...quick,
      bridgeFn: async () => { called = true; return { text: 'Bridge.', model: 'm', ttftMs: 1, totalMs: 2, ok: true }; },
    });
    session.hear(tangent);
    session.addFinalSentence('The tangent went off topic.');
    await flush();
    expect(called).toBe(false);
    expect(session.state.bridge).toBe('');
  });

  it('sends only finalized sentences from the tangent to the bridge model', async () => {
    let seen: string[] = [];
    const session = new Session(bridgePoints, 60, {
      ...quick,
      bridgeFn: async (input) => { seen = input.spoken; return bridgeOutcome; },
    });
    session.hear(['alpha', 'beta']);
    session.hear(tangent.slice(0, 4));
    session.addFinalSentence('The tangent was finalized. Another final sentence.');
    await flush();
    expect(seen).toEqual(['The tangent was finalized.', 'Another final sentence.']);
  });

  it('rejects a bridge that repeats the next point', async () => {
    const session = new Session(bridgePoints, 60, {
      ...quick,
      bridgeFn: async () => ({
        ...bridgeOutcome,
        text: 'So the detour brings us back to gamma delta epsilon zeta eta.',
      }),
    });
    session.hear(['alpha', 'beta']);
    session.hear(tangent);
    session.addFinalSentence('The tangent went off topic.');
    await flush();
    expect(session.state.bridge).toBe('');
    expect(session.state.error).toBe('');
    expect(session.state.events.some((event) => event.includes('bridge skipped: repeats the next point'))).toBe(true);
  });

  it('requests 1.5 s after going off script once six tangent words exist', async () => {
    let t = 0;
    let calls = 0;
    const session = new Session(bridgePoints, 60, {
      now: () => t,
      log: () => {},
      bridgeFn: async () => { calls += 1; return bridgeOutcome; },
    });
    session.hear(['alpha', 'beta']);
    session.hear(tangent);
    expect(session.state.ledger.state).toBe('OFF_SCRIPT');
    t = 500;
    session.tick(0.5);
    expect(calls).toBe(0);
    session.addFinalSentence('The tangent was finalized.');
    await flush();
    expect(calls).toBe(0);
    t = 1499;
    session.tick(0.999);
    expect(calls).toBe(0);
    t = 1500;
    session.tick(0.001);
    await flush();
    expect(calls).toBe(1);
    const raw = session.state.events.find((event) => event.includes('bridge shown')) ?? '';
    const body = raw.replace(/^\d\d:\d\d:\d\d · /, '');
    expect(plainActivity(body, session.state)).toBe('Bridge written · 0.0 s · shown 1.5 s after you drifted');
  });

  it('waits for six tangent words after the delay without waiting for a final result', async () => {
    let t = 0;
    let calls = 0;
    let seen: string[] = [];
    const session = new Session(bridgePoints, 60, {
      now: () => t,
      log: () => {},
      bridgeFn: async (input) => { calls += 1; seen = input.spoken; return bridgeOutcome; },
    });
    session.hear(['alpha', 'beta']);
    session.hear(tangent.slice(0, 4));
    t = 2000;
    session.tick(2);
    await flush();
    expect(calls).toBe(0);
    session.hear(tangent.slice(4, 6));
    await flush();
    expect(calls).toBe(1);
    expect(seen.join(' ')).toContain('zebra mountain coffee window planet orange');
  });

  it('keeps the bridge card until three words of the next line are said', async () => {
    const session = new Session(bridgePoints, 60, {
      ...quick,
      bridgeFn: async () => bridgeOutcome,
    });
    session.hear(['alpha', 'beta']);
    session.hear(tangent);
    session.addFinalSentence('The tangent was finalized.');
    await flush();
    expect(session.state.bridge).toContain('detour');
    session.hear(['gamma', 'delta']);
    expect(session.state.bridge).toContain('detour');
    session.hear(['epsilon']);
    expect(session.state.bridge).toBe('');
  });

  it('keeps one bridge unchanged through 40 seconds of silence', async () => {
    let t = 0;
    let calls = 0;
    const session = new Session(bridgePoints, 60, {
      now: () => t,
      ...quick,
      bridgeFn: async () => { calls += 1; return bridgeOutcome; },
    });
    session.hear(['alpha', 'beta']);
    session.hear(tangent);
    session.addFinalSentence('The tangent was finalized.');
    await flush();
    expect(session.state.bridge).toContain('detour');
    const shown = session.state.bridge;
    for (let second = 0; second < 40; second += 1) {
      t += 1000;
      session.tick(1);
    }
    await flush();
    expect(calls).toBe(1);
    expect(session.state.bridge).toBe(shown);
  });

  it('keeps one bridge for one drift and allows another only after returning to the script', async () => {
    let calls = 0;
    const session = new Session(bridgePoints, 60, {
      ...quick,
      bridgeCooldownMs: 0,
      bridgeFn: async () => {
        calls += 1;
        return {
          ...bridgeOutcome,
          text: calls === 1
            ? 'So the detour brings us back to the plan.'
            : 'A short detour returns us to the plan.',
        };
      },
    });
    session.hear(['alpha', 'beta']);
    session.hear(tangent);
    await flush();
    expect(calls).toBe(1);
    const first = session.state.bridge;
    session.hear(Array.from({ length: 11 }, (_, index) => 'zz' + index));
    await flush();
    expect(calls).toBe(1);
    expect(session.state.bridge).toBe(first);
    session.hear(['zz11']);
    await flush();
    expect(calls).toBe(1);
    expect(session.state.bridge).toBe(first);
    session.hear(Array.from({ length: 12 }, (_, index) => 'yy' + index));
    await flush();
    expect(calls).toBe(1);
    expect(session.state.bridge).toBe(first);

    session.hear(['gamma', 'delta', 'epsilon']);
    await flush();
    expect(session.state.ledger.state).toBe('ON_SCRIPT');
    expect(session.state.bridge).toBe('');
    session.hear(tangent);
    await flush();
    expect(calls).toBe(2);
    expect(session.state.bridge).not.toBe(first);
  });

  it('discards a bridge that arrives after the speaker has come back', async () => {
    let resolveBridge!: (outcome: typeof bridgeOutcome) => void;
    let calls = 0;
    const session = new Session(bridgePoints, 60, {
      ...quick,
      bridgeFn: () => {
        calls += 1;
        return new Promise((resolve) => { resolveBridge = resolve; });
      },
    });
    session.hear(['alpha', 'beta']);
    session.hear(tangent);
    session.addFinalSentence('The tangent was finalized.');
    expect(calls).toBe(1);
    session.hear(['gamma', 'delta', 'epsilon']);
    expect(session.state.events.some((event) => event.includes('Bridge not needed: you came back'))).toBe(true);
    resolveBridge(bridgeOutcome);
    await flush();
    expect(session.state.bridge).toBe('');
  });

  it('keeps its own 10-second cooldown between bridge requests', async () => {
    let t = 0;
    let calls = 0;
    const session = new Session(bridgePoints, 60, {
      now: () => t,
      offScriptDelayMs: 0,
      log: () => {},
      bridgeFn: async () => {
        calls += 1;
        return { text: '', model: 'm', ttftMs: 1, totalMs: 2, ok: false, failure: 'repeats the next point' };
      },
    });
    session.hear(['alpha', 'beta']);
    session.hear(tangent);
    session.addFinalSentence('The tangent was finalized.');
    await flush();
    expect(calls).toBe(1);
    t = 5000;
    session.tick(0);
    await flush();
    expect(calls).toBe(1);
    t = 10000;
    session.tick(0);
    await flush();
    expect(calls).toBe(2);
  });

  it('does not let an in-flight catch-up block the bridge', async () => {
    let resolveCatch!: (reply: CatchUpReply) => void;
    let bridgeCalls = 0;
    const points = [
      { id: 'p1', text: 'alpha beta gamma delta epsilon', must: true },
      { id: 'p2', text: 'one two three four five', must: false },
      { id: 'p3', text: 'six seven eight nine ten', must: false },
      { id: 'p4', text: Array.from({ length: 100 }, (_, index) => 'word' + index).join(' '), must: true },
    ];
    const session = new Session(points, 3, {
      now: () => 0,
      paceMeasured: true,
      offScriptDelayMs: 0,
      log: () => {},
      catchUpFn: () => new Promise((resolve) => { resolveCatch = resolve; }),
      bridgeFn: async () => { bridgeCalls += 1; return bridgeOutcome; },
    });
    session.hear(['alpha', 'beta', 'gamma', 'delta', 'epsilon']);
    session.tick(0);
    expect(session.catchUpCount).toBe(1);
    session.hear(tangent);
    session.addFinalSentence('The tangent was finalized.');
    await flush();
    expect(bridgeCalls).toBe(1);
    resolveCatch({ candidate: { lines: [], drops: [] }, model: 'c', ttftMs: 1, totalMs: 2, outputTokens: 0 });
    await flush();
  });

  it('keeps the bridge card on screen through a later re-plan', async () => {
    let t = 0;
    const session = new Session(bridgePoints, 60, {
      now: () => t,
      log: () => {},
      bridgeFn: async () => bridgeOutcome,
    });
    session.hear(['alpha', 'beta']);
    session.hear(tangent);
    session.addFinalSentence('The tangent was finalized.');
    t = 1500;
    session.tick(1.5);
    await flush();
    expect(session.state.bridge).toContain('detour');
    t = 3000;
    session.tick(1.5);
    expect(session.state.bridge).toContain('detour');
  });

  it('does not request a bridge after the last point and logs that nothing is left', async () => {
    let calls = 0;
    const session = new Session([{ id: 'p1', text: 'alpha beta gamma delta epsilon', must: true }], 60, {
      ...quick,
      bridgeFn: async () => { calls += 1; return bridgeOutcome; },
    });
    session.hear(['alpha', 'beta', 'gamma', 'delta', 'epsilon']);
    expect(session.state.ledger.points[0].status).toBe('said');
    session.hear(tangent);
    session.addFinalSentence('zebra mountain coffee window.');
    await flush();
    expect(calls).toBe(0);
    expect(session.state.bridge).toBe('');
    expect(session.state.events.some((event) => event.includes('Off script at the end: nothing left to bridge to'))).toBe(true);
  });

  it('does not bridge to a credited last point', async () => {
    let calls = 0;
    const session = new Session([{
      id: 'p1',
      text: 'alpha bravo charlie delta echo foxtrot golf hotel india juliet',
      must: true,
    }], 60, {
      ...quick,
      bridgeFn: async () => { calls += 1; return bridgeOutcome; },
    });
    session.hear(['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel']);
    expect(session.state.ledger.points[0].credited).toBe(true);
    expect(session.state.ledger.points[0].status).toBe('pending');
    session.hear(tangent);
    session.addFinalSentence('zebra mountain coffee window.');
    await flush();
    expect(calls).toBe(0);
    expect(session.state.events.some((event) => event.includes('Off script at the end: nothing left to bridge to'))).toBe(true);
  });
});
