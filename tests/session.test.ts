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

  it('credits a point at seventy percent and finishes it after 1.5 seconds of silence', () => {
    const talk = [{ id: 'p1', text: 'one two three four five six seven eight nine ten', must: true }];
    const session = new Session(talk, 600);
    session.hear(['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'qqq', 'qqq', 'qqq']);
    expect(session.state.ledger.points[0].credited).toBe(true);
    expect(session.state.ledger.points[0].finished).toBe(false);
    session.tick(1.5);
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
    expect(state.ledger.state).toBe('OFF_SCRIPT');
  });

  it('drops optional points to protect must-say points when the budget is tight', () => {
    const session = new Session(points, 2, { ...quick, paceMeasured: true, log: () => {} });
    session.hear(['alpha', 'beta']);
    const state = session.state;
    expect(state.frozen).toEqual(['gamma delta', 'epsilon omega']);
    expect(state.planned).toEqual([]);
    expect(state.ledger.points[1].status).toBe('pending');
    expect(state.ledger.points[3].status).toBe('dropped');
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

  it('ends OFF_SCRIPT for unrelated speech against a short script', () => {
    const session = new Session([{ id: 'p1', text: 'alpha beta gamma', must: true }], 60);
    session.hear(['zebra', 'mountain', 'coffee', 'window', 'planet', 'orange', 'river', 'pencil', 'cloud', 'table']);
    expect(session.state.ledger.state).toBe('OFF_SCRIPT');
  });

  it('advances Frozen and Planned as scheduled points are said', () => {
    const session = new Session(points, 60, quick);
    session.hear(['zz', 'zz', 'zz', 'zz', 'zz', 'zz']);
    expect(session.state.frozen).toEqual(['alpha beta', 'gamma delta']);
    session.hear(['alpha', 'beta']);
    expect(session.state.frozen).toEqual(['gamma delta', 'epsilon omega']);
    expect(session.state.planned).toEqual([{ id: 'p4', text: 'eta theta' }]);
  });

  it('does not report missed words or complete a point from unrelated common words', () => {
    const session = new Session([
      { id: 'p1', text: 'Last quarter our onboarding took nine days, and every team knew that was too slow.', must: false },
    ], 60);
    session.hear([
      'zebra', 'mountain', 'coffee', 'that', 'window', 'planet', 'orange', 'was',
      'river', 'pencil', 'cloud', 'table', 'garden', 'silver', 'market', 'winter',
      'summer', 'bridge', 'yellow', 'purple', 'basket', 'forest', 'lantern', 'cactus',
    ]);
    expect(session.state.missed).toEqual([]);
    expect(session.state.ledger.points.every((point) => point.status === 'pending')).toBe(true);
  });

  it('never lists individual skipped words as missed', () => {
    const session = new Session([
      { id: 'p1', text: 'alpha bravo charlie delta echo foxtrot golf hotel india juliet', must: false },
    ], 600);
    session.hear(['alpha', 'charlie', 'delta']);
    expect(session.state.missed).toEqual([]);
    expect(session.state.ledger.points[0].status).toBe('pending');
    session.hear(['echo', 'foxtrot', 'golf', 'hotel']);
    session.tick(1.5);
    expect(session.state.ledger.points[0].status).toBe('said');
    expect(session.state.missed).toEqual([]);
  });

  it('credits a point when Chrome writes number words as digits', () => {
    const session = new Session([
      { id: 'p1', text: 'We cut the steps from fourteen to five and the time from nine days to two.', must: true },
    ], 600);
    session.hear(['we', 'cut', 'the', 'steps', '14', '5', 'from', '9', 'days', 'and', 'the', 'time', 'from']);
    session.tick(1.5);
    expect(session.state.ledger.points[0].status).toBe('said');
    expect(session.state.missed).toEqual([]);
  });

  it('credits a percentage point when Chrome writes 20 percent', () => {
    const session = new Session([
      { id: 'p1', text: 'Revenue grew 20% last quarter', must: true },
    ], 600);
    session.hear(['revenue', 'grew', '20', 'percent', 'last', 'quarter']);
    expect(session.state.ledger.points[0].status).toBe('said');
  });

  it('lists a must-say point passed without being said, by its text', () => {
    const session = new Session(points, 60, quick);
    session.hear(['alpha', 'epsilon', 'omega']);
    expect(session.state.missed).toEqual(['alpha beta']);
  });

  it('does not pre-credit a later point from words heard inside an earlier point', () => {
    const filler = Array.from({ length: 40 }, (_, i) => 'filler' + i).join(' ');
    const session = new Session(
      [
        { id: 'p1', text: filler, must: false },
        { id: 'p2', text: 'leaders economy will wrap up summit in Miami today', must: false },
      ],
      600,
    );
    session.hear(['lead', 'qqq', 'econ', 'qqq', 'will', 'wrap', 'qqq', 'summ', 'qqq', 'Miami', 'today']);
    expect(session.state.ledger.points[1].credited).toBe(false);
    expect(session.state.ledger.points[1].status).toBe('pending');
    expect(session.state.missed).toEqual([]);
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
    for (let index = 0; index < 8; index += 1) {
      session.tick(0.5);
      session.hear(['word' + index]);
    }
    expect(session.state.ledger.paceWpm).toBe(150);
    session.tick(0.5);
    session.hear(['last']);
    session.tick(0.5);
    expect(session.state.ledger.paceWpm).toBe(120);
  });
  it('measures pace from the first spoken word, ignoring silence before it', () => {
    const session = new Session(points, 60);
    session.tick(10);
    for (let index = 0; index < 14; index += 1) {
      session.hear(['alpha']);
      session.tick(60 / 160);
    }
    expect(Math.round(session.state.ledger.paceWpm)).toBe(160);
  });
});
