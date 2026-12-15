import { describe, expect, it } from 'vitest';
import { Session } from '../src/session';

const points = [
  { id: 'p1', text: 'alpha beta', must: true },
  { id: 'p2', text: 'gamma delta', must: false },
  { id: 'p3', text: 'epsilon omega', must: true },
  { id: 'p4', text: 'eta theta', must: false },
];

const quick = { offScriptDelayMs: 0, cooldownMs: 0 };

describe('Session', () => {
  it('marks a point said when its words are heard', () => {
    const session = new Session(points, 600);
    session.hear(['alpha', 'beta']);
    expect(session.state.ledger.points[0].status).toBe('said');
  });

  it('marks a point said at seventy percent of its words', () => {
    const talk = [{ id: 'p1', text: 'one two three four five six seven eight nine ten', must: true }];
    const session = new Session(talk, 600);
    session.hear(['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'qqq', 'qqq', 'qqq']);
    expect(session.state.ledger.points[0].status).toBe('said');
  });

  it('marks the point said when days is heard as daze', () => {
    const session = new Session([{ id: 'p1', text: 'nine days to two', must: true }], 600);
    session.hear(['nine', 'daze', 'to', 'two']);
    expect(session.state.ledger.points[0].status).toBe('said');
  });

  it('schedules the remaining points off script and freezes the first two', () => {
    const session = new Session(points, 60, quick);
    session.hear(['alpha', 'beta']);
    session.hear(['zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    const state = session.state;
    expect(state.frozen).toEqual(['gamma delta', 'epsilon omega']);
    expect(state.planned).toEqual([{ id: 'p4', text: 'eta theta' }]);
    expect(state.ledger.state).toBe('ON_SCRIPT');
  });

  it('asks for one bridge sentence after drifting off script', async () => {
    const session = new Session(points, 60, {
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
    const session = new Session([{ id: 'p1', text: 'alpha beta', must: true }], 60, {
      ...quick,
      bridgeFn: async () => ({ text: 'So the detour brings us back.', model: 'm', ttftMs: 1, totalMs: 2, ok: true }),
    });
    session.hear(['zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(session.state.bridge).toContain('detour');
    session.hear(['alpha', 'beta']);
    expect(session.state.bridge).toBe('');
    expect(session.state.ledger.points[0].status).toBe('said');
  });

  it('rejects a bridge that mentions a short greeting point', async () => {
    const session = new Session([{ id: 'p1', text: 'Hi Arun!!', must: true }], 60, {
      ...quick,
      bridgeFn: async () => ({
        text: 'The system and app are met, and for Arun.',
        model: 'm',
        ttftMs: 1,
        totalMs: 2,
        ok: true,
      }),
    });
    session.hear(['zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(session.state.bridge).toBe('');
    expect(session.state.error).toContain('repeats the next point');
  });

  it('rejects a bridge that repeats the next point', async () => {
    const session = new Session(points, 60, {
      ...quick,
      bridgeFn: async () => ({
        text: 'So the detour brings us back to gamma delta.',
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
    expect(session.state.error).toContain('repeats the next point');
  });

  it('drops optional points from the end when the budget is tight', () => {
    const session = new Session(points, 2, quick);
    session.hear(['alpha', 'beta']);
    session.hear(['zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    const state = session.state;
    expect(state.frozen).toEqual(['gamma delta', 'epsilon omega']);
    expect(state.planned).toEqual([]);
    expect(state.ledger.points[1].status).toBe('pending');
  });

  it('shows the script from the start and waits for off script to last before rescheduling', () => {
    let t = 0;
    const session = new Session(points, 60, { now: () => t });
    expect(session.state.frozen).toEqual(['alpha beta', 'gamma delta']);
    session.hear(['alpha', 'beta', 'zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    expect(session.state.ledger.frozenLines).toEqual([]);
    t = 3000;
    session.hear(['zz']);
    expect(session.state.frozen).toEqual(['gamma delta', 'epsilon omega']);
  });

  it('does not reschedule once the budget is gone', () => {
    const session = new Session(points, 0, quick);
    const before = session.state.ledger.frozenLines;
    session.hear(['alpha', 'beta', 'zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    expect(session.state.ledger.frozenLines).toEqual(before);
  });

  it('shows the partial sentence as it is heard', () => {
    const session = new Session(points, 60);
    session.hear(['hello']);
    expect(session.state.partial).toBe('hello');
    session.hear(['there.']);
    expect(session.state.partial).toBe('');
    expect(session.state.ledger.spoken).toContain('hello there.');
  });

  it('collects missed script words', () => {
    const session = new Session(points, 60, quick);
    session.hear(['alpha', 'epsilon', 'omega']);
    expect(session.state.missed).toContain('beta');
  });

  it('marks a far point said from noisy scattered matches and reports its missing words', () => {
    const filler = Array.from({ length: 40 }, (_, i) => 'filler' + i).join(' ');
    const session = new Session(
      [
        { id: 'p1', text: filler, must: false },
        { id: 'p2', text: 'leaders economy will wrap up summit in Miami today', must: false },
      ],
      600,
    );
    session.hear(['lead', 'qqq', 'econ', 'qqq', 'will', 'wrap', 'qqq', 'summ', 'qqq', 'Miami', 'today']);
    expect(session.state.ledger.points[1].status).toBe('said');
    expect(session.state.missed).toEqual(expect.arrayContaining(['up', 'in']));
  });

  it('keeps the full transcript while the ledger keeps the last three sentences', () => {
    const session = new Session(points, 60);
    session.hear(['one.', 'two.', 'three.', 'four.']);
    expect(session.state.transcript).toEqual(['one.', 'two.', 'three.', 'four.']);
    expect(session.state.ledger.spoken).toEqual(['two.', 'three.', 'four.']);
  });

  it('records tangents in the spoken history', () => {
    const session = new Session(points, 60, quick);
    session.hear(['alpha', 'beta', 'zz', 'zz', 'zz', 'zz', 'zz', 'zz', 'outro.']);
    expect(session.state.ledger.spoken.join(' ')).toContain('zz');
  });

  it('labels must-say chips said or scheduled', () => {
    const session = new Session(points, 60, quick);
    session.hear(['alpha', 'beta']);
    session.hear(['zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    expect(session.state.chips.map((chip) => [chip.id, chip.state])).toEqual([
      ['p1', 'said'],
      ['p3', 'scheduled'],
    ]);
  });

  it('keeps the default pace until there is enough speech to measure', () => {
    const session = new Session(points, 60);
    session.tick(1);
    session.hear(['alpha']);
    expect(session.state.ledger.paceWpm).toBe(150);
    session.tick(5);
    session.hear(['beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota', 'kappa']);
    expect(session.state.ledger.paceWpm).toBe(100);
  });
});
