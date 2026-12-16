import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Session } from '../src/session';
import type { BridgeOutcome, CatchUpReply } from '../src/planner';
import type { CatchUpPoint } from '../src/verifier';

const fixture = (id: string) =>
  JSON.parse(
    readFileSync(fileURLToPath(new URL('../fixtures/' + id + '.json', import.meta.url)), 'utf8'),
  );

const ids = ['talk-1', 'talk-2', 'talk-3', 'talk-4', 'talk-5'];
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const bridge: BridgeOutcome = {
  text: 'So the detour brings us back to the next point.',
  model: 'stub', ttftMs: 1, totalMs: 2, ok: true,
};

function stubCandidate(input: { points: CatchUpPoint[]; budget: number }): CatchUpReply {
  const must = input.points.filter((point) => point.must);
  const optional = input.points.filter((point) => !point.must);
  const lines: Array<{ id: string; text: string }> = must.map((point) => ({ id: point.id, text: point.text }));
  let total = must.reduce((sum, point) => sum + point.words, 0);
  for (const point of optional) {
    if (total + point.words <= input.budget) {
      lines.push({ id: point.id, text: point.text });
      total += point.words;
    }
  }
  const kept = new Set(lines.map((line) => line.id));
  const drops = input.points.filter((point) => !kept.has(point.id)).map((point) => point.id);
  return { candidate: { lines, drops }, model: 'stub', ttftMs: 1, totalMs: 2, outputTokens: 10 };
}

describe('catch-up integration over every fixture slow variant', () => {
  for (const id of ids) {
    it(id + '/slow applies a verified rewrite and tracks the shortened plan', async () => {
      const talk = fixture(id);
      const variant = talk.variants.slow;
      const wpm = 150 * (variant.wpmFactor ?? 1);
      const session = new Session(talk.points, talk.targetSec, {
        offScriptDelayMs: 0, cooldownMs: 0, log: () => {},
        bridgeFn: async () => bridge,
        catchUpFn: async (input) => stubCandidate(input),
      });
      let caught = 0;
      let beforeFrozen: string[] = [];
      for (const word of variant.transcript.split(/\s+/).filter(Boolean)) {
        session.hear([word]);
        session.tick(60 / wpm);
        if (session.catchUpCount > caught) {
          caught = session.catchUpCount;
          beforeFrozen = [...session.state.frozen];
          await flush();
        }
        if (session.state.caughtUpMs !== null || session.state.keptReason) break;
      }
      const state = session.state;
      expect(state.keptReason).toBe('');
      expect(state.caughtUpMs).not.toBeNull();
      expect(state.frozen).toEqual(beforeFrozen);
      expect(state.planned.some((line) => line.shortened)).toBe(true);
      const pendingMust = state.ledger.points.filter((point) => point.must && point.status === 'pending');
      for (const point of pendingMust) {
        expect(state.planned.some((line) => line.id === point.id) || state.frozen.includes(point.text)).toBe(true);
      }
    });
  }
});