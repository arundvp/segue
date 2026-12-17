import { describe, expect, it } from 'vitest';
import { Session } from '../src/session';
import { DEMO_POINTS, DEMO_TARGET_SEC } from '../src/ui-demo';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const bridgeOutcome = {
  text: 'So the detour brings us back to the next point.',
  model: 'stub',
  ttftMs: 1,
  totalMs: 2,
  ok: true,
};

describe('bridge simulation at 100 wpm', () => {
  it('requests a bridge within 5 s of a 20-word tangent at 100 wpm with no final results', async () => {
    let t = 0;
    let requestedAt: number | null = null;
    let calls = 0;
    let seen: string[] = [];
    const session = new Session(DEMO_POINTS, DEMO_TARGET_SEC, {
      now: () => t,
      log: () => {},
      bridgeFn: async (input) => {
        calls += 1;
        requestedAt = t;
        seen = input.spoken;
        return bridgeOutcome;
      },
    });
    for (const word of DEMO_POINTS[0].text.split(/\s+/)) {
      session.hear([word]);
      session.tick(0.6);
      t += 600;
    }
    session.addFinalSentence(DEMO_POINTS[0].text);
    const tangentStart = t;
    const tangent = [
      'quokka', 'narwhal', 'platypus', 'pangolin', 'wombat', 'capybara', 'axolotl', 'okapi', 'tapir', 'lemur',
      'gecko', 'iguana', 'pelican', 'walrus', 'badger', 'ferret', 'otter', 'marmot', 'alpaca', 'yak',
    ];
    for (let index = 0; index < tangent.length; index += 1) {
      session.hear([tangent[index]]);
      session.tick(0.6);
      t += 600;
    }
    await flush();
    expect(session.state.ledger.state).toBe('OFF_SCRIPT');
    expect(calls).toBeGreaterThanOrEqual(1);
    expect(requestedAt).not.toBeNull();
    expect(requestedAt! - tangentStart).toBeLessThanOrEqual(5000);
    expect(seen.join(' ')).toContain('quokka narwhal platypus pangolin wombat capybara');
  });

  it('reading the demo script in order never goes off script or requests a bridge', async () => {
    let t = 0;
    let calls = 0;
    const states: string[] = [];
    const session = new Session(DEMO_POINTS, DEMO_TARGET_SEC, {
      now: () => t,
      log: () => {},
      bridgeFn: async () => { calls += 1; return bridgeOutcome; },
    });
    for (const point of DEMO_POINTS) {
      for (const word of point.text.split(/\s+/)) {
        session.hear([word]);
        session.tick(0.6);
        t += 600;
        states.push(session.state.ledger.state);
      }
      session.addFinalSentence(point.text);
    }
    expect(states).not.toContain('OFF_SCRIPT');
    expect(calls).toBe(0);
    expect(session.state.events.some((event) => /off script/i.test(event))).toBe(false);
  });
});
