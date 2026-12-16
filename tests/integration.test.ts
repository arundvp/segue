import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Session } from '../src/session';
import { checkBridge } from '../src/verifier';
import type { BridgeOutcome } from '../src/planner';

const fixture = (id: string) =>
  JSON.parse(
    readFileSync(fileURLToPath(new URL('../fixtures/' + id + '.json', import.meta.url)), 'utf8'),
  );

const ids = ['talk-1', 'talk-2', 'talk-3', 'talk-4', 'talk-5'];
const variants = ['tangent', 'skip', 'slow', 'reorder'] as const;

const bridge: BridgeOutcome = {
  text: 'So the detour brings us back to the next point.',
  model: 'stub',
  ttftMs: 1,
  totalMs: 2,
  ok: true,
};

function run(id: string, variant: string) {
  const talk = fixture(id);
  const session = new Session(talk.points, talk.targetSec, {
    offScriptDelayMs: 0,
    cooldownMs: 0,
    bridgeFn: async () => bridge,
  });
  const variantData = talk.variants[variant];
  const wpm = 150 * (variantData.wpmFactor ?? 1);
  const words = variantData.transcript.split(/\s+/).filter(Boolean);
  for (const word of words) {
    session.hear([word]);
    session.tick(60 / wpm);
    if (session.state.ledger.frozenLines.length > 0) break;
  }
  return { session, talk };
}

describe('full session over every fixture and variant', () => {
  for (const id of ids) {
    for (const variant of variants) {
      it(id + '/' + variant + ' produces a schedule', () => {
        const { session } = run(id, variant);
        const state = session.state;
        expect(state.ledger.frozenLines.length).toBeGreaterThan(0);
        const scheduled = [...state.frozen, ...state.planned.map((line) => line.id)];
        expect(scheduled.length).toBeGreaterThan(0);
        const mustSay = state.ledger.points.filter((p) => p.must && p.status === 'pending');
        for (const point of mustSay) {
          const inPlan = state.planned.some((line) => line.id === point.id);
          expect(inPlan || state.frozen.includes(point.text)).toBe(true);
        }
      });
    }
  }

  it('tangent asks for a bridge and shows it', async () => {
    const { session } = run('talk-1', 'tangent');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(session.state.bridge).toContain('detour');
    expect(checkBridge(session.state.bridge, session.state.ledger, session.state.ledger.spoken)).toBe('pass');
  });

  it('skip lists the passed must-say point by its text and nothing else', () => {
    const { session, talk } = run('talk-1', 'skip');
    expect(session.state.missed).toContain(talk.points[4].text);
    for (const text of session.state.missed) {
      const point = talk.points.find((candidate: { text: string }) => candidate.text === text);
      expect(point?.must).toBe(true);
    }
  });

  it('slow drops optional points instead of shortening them', () => {
    const { session, talk } = run('talk-1', 'slow');
    const scheduled = session.state.frozen.length + session.state.planned.length;
    expect(scheduled).toBeLessThan(talk.points.length);
  });

  it('a perfect read keeps the initial schedule', () => {
    const talk = fixture('talk-1');
    const session = new Session(talk.points, talk.targetSec, {
      offScriptDelayMs: 0,
      cooldownMs: 0,
      bridgeFn: async () => bridge,
    });
    const before = [...session.state.ledger.frozenLines];
    for (const word of talk.points.map((p: { text: string }) => p.text).join(' ').split(/\s+/)) {
      session.hear([word]);
      session.tick(0.4);
    }
    expect(session.state.ledger.frozenLines).toEqual(before);
  });
});
