import { describe, expect, it } from 'vitest';
import { countWords, createLedger, restorePoint, type Ledger, type PointInput } from '../src/ledger';
import { Session } from '../src/session';
import { DEMO_POINTS } from '../src/ui-demo';
import { clockSummary, comingUp, finishMetrics, plainActivity } from '../src/ui-format';
import type { CatchUpReply } from '../src/planner';

const wait = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));
const SHORT_P4 = 'We cut steps fourteen to five time nine days to two without removing security check.';
const reply = (): CatchUpReply => ({
  candidate: { lines: [{ id: 'p4', text: SHORT_P4 }], drops: [] },
  model: 'stub', ttftMs: 1, totalMs: 10, outputTokens: 5,
});

function droppedInPlan(state: Session['state']): string[] {
  const ids = new Set<string>();
  for (const text of state.frozen) {
    const point = state.ledger.points.find((candidate) => candidate.text === text);
    if (point?.status === 'dropped') ids.add(point.id);
  }
  for (const line of state.planned) {
    const point = state.ledger.points.find((candidate) => candidate.id === line.id);
    if (point?.status === 'dropped') ids.add(line.id);
  }
  return [...ids];
}

function expectProjectionMatchesShown(session: Session): void {
  const state = session.state;
  const shownWords = [...state.frozen, ...state.planned.map((line) => line.text)]
    .reduce((total, text) => total + countWords(text), 0);
  const projected = state.ledger.elapsedSec + (shownWords / state.ledger.paceWpm) * 60;
  const diff = Math.round(state.ledger.targetSec - projected);
  const expected = diff > 1
    ? 'on pace to finish ' + diff + ' s early'
    : diff < -1
      ? Math.abs(diff) + ' s behind'
      : 'right on pace';
  expect(clockSummary(state)).toContain(expected);
}

async function liveCutReproduction(): Promise<Session> {
  let now = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const session = new Session(DEMO_POINTS, 120, {
    now: () => now,
    log: () => {},
    paceMeasured: true,
    catchUpFn: async () => { await gate; return reply(); },
  });
  session.tick(15);
  (session as unknown as { ledger: Ledger }).ledger = {
    ...session.state.ledger,
    paceWpm: 102,
  };
  for (const word of DEMO_POINTS[0].text.split(/\s+/).slice(0, 19)) session.hear([word]);
  expect(session.state.ledger.points[0]).toMatchObject({ status: 'pending', credited: true, finished: false });
  session.cutTarget(60);
  session.tick(1);
  session.tick(1);
  now = 19000;
  release();
  await wait();
  return session;
}

describe('plan consistency after the live 0:15 cut', () => {
  it('reproduces the stale frozen point and leaves only p2 and shortened p4 in the plan', async () => {
    const session = await liveCutReproduction();
    const state = session.state;
    expect(state.ledger.points.map((point) => [point.id, point.status, point.dropReason ?? ''])).toEqual([
      ['p1', 'said', ''],
      ['p2', 'pending', ''],
      ['p3', 'dropped', 'catch-up'],
      ['p4', 'pending', ''],
      ['p5', 'dropped', 'catch-up'],
    ]);
    expect((session as unknown as { order: string[] }).order).toEqual(['p2', 'p4']);
    expect(state.frozen).toEqual([DEMO_POINTS[1].text, SHORT_P4]);
    expect(state.nextShortened).toEqual({
      originalWords: countWords(DEMO_POINTS[3].text),
      currentWords: countWords(SHORT_P4),
    });
    expect(state.planned).toEqual([]);
    expect(droppedInPlan(state)).toEqual([]);
    expect(state.ledger.paceWpm).toBe(102);
    expect(clockSummary(state)).not.toContain('behind');
    expectProjectionMatchesShown(session);
    expect(state.events.find((event) => event.includes('catch-up applied')) ?? '')
      .toContain('shortened: p4="' + SHORT_P4 + '"');
  });

  it('never shows a dropped point under Now or Next and promotes p4 when dropped p3 was Next', async () => {
    const session = await liveCutReproduction();
    const state = session.state;
    expect(droppedInPlan(state)).toEqual([]);
    expect(state.frozen[0]).toBe(DEMO_POINTS[1].text);
    expect(state.frozen[1]).toBe(SHORT_P4);
    const dropped = comingUp(state).filter((item) => item.kind === 'dropped').map((item) => item.id);
    expect(dropped).toEqual(['p3', 'p5']);
  });

  it('never drops the point under Now when a catch-up becomes stale', async () => {
    let now = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const session = new Session(DEMO_POINTS, 120, {
      now: () => now,
      log: () => {},
      paceMeasured: true,
      catchUpFn: async () => { await gate; return reply(); },
    });
    session.tick(15);
    (session as unknown as { ledger: Ledger }).ledger = {
      ...session.state.ledger,
      paceWpm: 102,
      points: session.state.ledger.points.map((point, index) =>
        index < 2 ? { ...point, credited: true } : point),
    };
    session.hear(['unrelated']);
    session.cutTarget(60);
    session.tick(1);
    session.tick(1);
    now = 19000;
    release();
    await wait();
    const state = session.state;
    expect(state.ledger.points[0].status).toBe('said');
    expect(state.ledger.points[1].status).toBe('said');
    expect(state.ledger.points[2].status).toBe('pending');
    expect(state.frozen[0]).toBe(DEMO_POINTS[2].text);
    expect(state.frozen[1]).toBe(SHORT_P4);
    expect(droppedInPlan(state)).toEqual([]);
  });

  it('keeps Activity dropped count, Coming up dropped lines and finish summary in agreement', async () => {
    const session = await liveCutReproduction();
    const state = session.state;
    const catchUp = state.events.find((event) => event.includes('catch-up applied')) ?? '';
    const body = catchUp.replace(/^\d\d:\d\d:\d\d · /, '');
    expect(plainActivity(body, state)).toBe('Caught up: 1 line shortened, 2 dropped');
    expect(comingUp(state).filter((item) => item.kind === 'dropped')).toHaveLength(2);
    expect(finishMetrics(state).linesDropped).toBe(2);
    expectProjectionMatchesShown(session);
  });
});

describe('plan consistency after guard drops and restores', () => {
  const points: PointInput[] = [
    { id: 'p1', text: 'one two three four five six seven eight nine ten', must: false },
    { id: 'p2', text: 'alpha beta gamma delta epsilon', must: false },
    { id: 'p3', text: 'six seven eight nine ten', must: true },
    { id: 'p4', text: 'eleven twelve thirteen fourteen fifteen', must: true },
  ];

  it('promotes Next and lists the dropped Next point in Coming up after a must-say guard drop', async () => {
    const session = new Session(points, 10, { now: () => 0, paceMeasured: true, log: () => {} });
    session.tick(0);
    await wait(0);
    const state = session.state;
    expect(state.ledger.points[1].status).toBe('dropped');
    expect(state.ledger.points[1].dropReason).toBe('must-say');
    expect(state.frozen).toEqual([points[0].text, points[2].text]);
    expect(state.planned).toEqual([{ id: 'p4', text: points[3].text }]);
    expect(droppedInPlan(state)).toEqual([]);
    expect(comingUp(state).find((item) => item.id === 'p2')).toMatchObject({
      kind: 'dropped',
      dropReason: 'must-say',
    });
    expect(comingUp(state).filter((item) => item.kind === 'dropped')).toHaveLength(1);
    expect(finishMetrics(state).linesDropped).toBe(1);
    expect(plainActivity('catch-up applied (normal, 0 lines shortened, 1 ms, m); dropped: p2', state))
      .toBe('Caught up: 0 lines shortened, 1 dropped');
    expectProjectionMatchesShown(session);
  });

  it('restores a dropped point into the displayed plan and clears it from dropped counts', () => {
    const five: PointInput[] = [
      { id: 'p1', text: 'one two', must: true },
      { id: 'p2', text: 'three four', must: true },
      { id: 'p3', text: 'five six', must: true },
      { id: 'p4', text: 'seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twentyone twentytwo twentythree twentyfour twentyfive twentysix twentyseven', must: true },
      { id: 'p5', text: 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega', must: false },
    ];
    const session = new Session(five, 100, { now: () => 0, log: () => {} });
    const ledger = createLedger(five, 100);
    (session as unknown as { ledger: Ledger }).ledger = {
      ...ledger,
      elapsedSec: 29,
      paceWpm: 60,
      points: ledger.points.map((point, index) => {
        if (index < 3) return { ...point, status: 'said' as const };
        if (index === 4) return { ...point, status: 'dropped' as const, dropReason: 'time' as const };
        return point;
      }),
    };
    session.tick(0);
    const state = session.state;
    expect(state.ledger.points[4].status).toBe('pending');
    expect(state.frozen).toEqual([five[3].text, five[4].text]);
    expect(droppedInPlan(state)).toEqual([]);
    expect(comingUp(state).filter((item) => item.kind === 'dropped')).toHaveLength(0);
    expect(finishMetrics(state).linesDropped).toBe(0);
    expectProjectionMatchesShown(session);
  });

  it('updates the Activity dropped count when a dropped point is restored', () => {
    const ledger = createLedger([
      { id: 'p1', text: 'one two three', must: true },
      { id: 'p2', text: 'four five six', must: true },
      { id: 'p3', text: 'seven eight nine', must: false },
      { id: 'p4', text: 'ten eleven twelve', must: false },
    ], 60);
    const withDropped: Ledger = {
      ...ledger,
      points: ledger.points.map((point, index) =>
        index >= 2 ? { ...point, status: 'dropped' as const, dropReason: 'time' as const } : point),
    };
    const before = {
      ledger: withDropped,
      frozen: [], planned: [], readingLines: [], droppedLines: [], paused: false, ended: false, chips: [], model: '', rewriteMs: 0, rewriting: false, error: '',
      keptReason: '', caughtUpMs: null, bridge: '', partial: '', transcript: [], missed: [],
      events: [], originals: new Map<string, string>(),
    };
    const after = { ...before, ledger: restorePoint(withDropped, 'p4') };
    const raw = 'catch-up applied (normal, 1 lines shortened, 1 ms, m); dropped: p3, p4';
    expect(plainActivity(raw, before)).toBe('Caught up: 1 line shortened, 2 dropped');
    expect(plainActivity(raw, after)).toBe('Caught up: 1 line shortened, 1 dropped');
    expect(comingUp(before).filter((item) => item.kind === 'dropped')).toHaveLength(2);
    expect(comingUp(after).filter((item) => item.kind === 'dropped')).toHaveLength(1);
    expect(finishMetrics(before).linesDropped).toBe(2);
    expect(finishMetrics(after).linesDropped).toBe(1);
  });
});
