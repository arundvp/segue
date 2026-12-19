import { describe, expect, it } from 'vitest';
import { Session } from '../src/session';
import { alignWord, buildScript, initialAlignState, reanchorAlign } from '../src/aligner';
import { createLedger } from '../src/ledger';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('plan changes preserve current-line progress', () => {
  it('re-anchors the current point offset and matched words after earlier points are removed', () => {
    const previous = buildScript(createLedger([
      { id: 'p1', text: 'one two', must: false },
      { id: 'p2', text: 'three four five', must: true },
      { id: 'p3', text: 'six seven', must: false },
    ], 60).points);
    const next = buildScript(createLedger([
      { id: 'p2', text: 'three four five', must: true },
      { id: 'p3', text: 'six seven', must: false },
    ], 60).points);
    const mapped = reanchorAlign(next, previous, {
      position: 4, unmatched: 0, recent: [3], matched: [2, 3],
    }, 'p2');
    expect(mapped.position).toBe(2);
    expect(mapped.recent).toEqual([1]);
    expect(mapped.matched).toEqual([0, 1]);
  });

  it('moves a current line that was at its first word back to index zero when a restored point follows it', () => {
    const previous = buildScript(createLedger([
      { id: 'p2', text: 'three four', must: false },
      { id: 'p4', text: 'five six seven', must: true },
    ], 60).points);
    const next = buildScript(createLedger([
      { id: 'p4', text: 'five six seven', must: true },
      { id: 'p5', text: 'eight nine', must: false },
    ], 60).points);
    const mapped = reanchorAlign(next, previous, {
      position: 3, unmatched: 0, recent: [2], matched: [2],
    }, 'p4');
    expect(mapped.position).toBe(1);
    expect(mapped.recent).toEqual([0]);
    expect(mapped.matched).toEqual([0]);
  });
});

describe('off-script tracking stays on the current line', () => {
  it('does not move into a later point while the speaker is off script', () => {
    const script = buildScript(createLedger([
      { id: 'p3', text: 'they found forms that asked for the same company details', must: true },
      { id: 'p4', text: 'we cut the steps and the time from nine days to two', must: false },
    ], 60).points);
    let state = { ...initialAlignState(), unmatched: 4 };
    state = alignWord(state, 'we', script, { stayInPoint: 'p3' }).state;
    const outcome = alignWord(state, 'cut', script, { stayInPoint: 'p3' });
    expect(outcome.state.position).toBe(0);
    expect(outcome.event).toBe('OFF_SCRIPT');
  });

  it('does not skip across a point boundary when only one confirming word is non-common', () => {
    const script = buildScript(createLedger([
      { id: 'p1', text: 'alpha beta', must: false },
      { id: 'p2', text: 'gamma the', must: false },
      { id: 'p3', text: 'epsilon zeta', must: true },
    ], 60).points);
    const state = { position: 2, unmatched: 0, recent: [], matched: [] };
    const first = alignWord(state, 'the', script);
    const outcome = alignWord(first.state, 'epsilon', script);
    expect(outcome.event).toBe('ON_SCRIPT');
    expect(outcome.state.position).toBe(2);
    expect(outcome.skipped).toEqual([]);
  });

  it('keeps the current line fixed when a tangent shares words with a later line', () => {
    const points = [
      { id: 'p1', text: 'alpha beta', must: true },
      { id: 'p2', text: 'gamma delta', must: false },
      { id: 'p3', text: 'they found forms that asked the same company details and read a year', must: true },
      { id: 'p4', text: 'we cut the steps and the time from nine days to two', must: false },
    ];
    const session = new Session(points, 600, { log: () => {} });
    session.hear(['alpha', 'beta']);
    session.hear(['gamma', 'delta']);
    session.hear(['zebra', 'mountain', 'coffee', 'window']);
    session.hear(['the', 'time']);
    expect(session.state.ledger.state).toBe('OFF_SCRIPT');
    expect(session.state.frozen[0]).toBe(points[2].text);
    expect(session.state.ledger.points[2].status).toBe('pending');
  });
});

describe('bridge reading', () => {
  it('counts bridge words as reading the bridge without moving the tracker', async () => {
    const points = [
      { id: 'p1', text: 'alpha beta', must: true },
      { id: 'p2', text: 'gamma delta', must: false },
      { id: 'p3', text: 'The approval emails no one had read in more than a year today.', must: true },
      { id: 'p4', text: 'Next line starts here with five words.', must: false },
    ];
    const bridge = 'Good tangent on the forms, which brings me back to the approval emails no one has read.';
    let calls = 0;
    const session = new Session(points, 600, {
      now: () => 0,
      offScriptDelayMs: 0,
      cooldownMs: 0,
      bridgeCooldownMs: 0,
      log: () => {},
      bridgeFn: async () => {
        calls += 1;
        return { ok: true, text: bridge, model: 'stub', ttftMs: 1, totalMs: 2, outputTokens: 10 };
      },
    });
    session.hear(['alpha', 'beta']);
    session.hear(['gamma', 'delta']);
    session.hear(['zebra', 'mountain', 'coffee', 'window', 'planet', 'orange']);
    session.addFinalSentence('zebra mountain coffee window planet orange.');
    await flush();
    expect(calls).toBe(1);
    expect(session.state.bridge).toBe(bridge);
    const current = session.state.frozen[0];
    for (const word of bridge.replace(/[.,]/g, '').split(/\s+/)) session.hear([word]);
    await flush();
    expect(session.state.frozen[0]).toBe(current);
    expect(session.state.ledger.points[2].status).toBe('pending');
    expect(calls).toBe(1);
    for (const word of points[2].text.replace(/[.,]/g, '').split(/\s+/)) session.hear([word]);
    await flush();
    expect(session.state.ledger.points[2].status).toBe('said');
    expect(session.state.bridge).toBe('');
  });
});
