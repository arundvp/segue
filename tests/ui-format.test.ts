import { describe, expect, it } from 'vitest';
import { createLedger, markDropped, setPointText } from '../src/ledger';
import { chipsFor, plannedForDisplay, type SessionState } from '../src/view';
import {
  allPointsCovered, clockSummary, comingUp, completionActivity, convertEvent, dropNote, finishHeadline, finishMetrics,
  finishedSummary, listeningPill, liveBanner, mustSayItems, plainActivity, setupSummary, sortActivity, truncateWords,
} from '../src/ui-format';

function stateWith(overrides: Partial<SessionState> = {}): SessionState {
  const ledger = createLedger([{ id: 'p1', text: 'one two three', must: true }], 60);
  return {
    ledger,
    frozen: [],
    planned: [],
    readingLines: [],
    droppedLines: [],
    paused: false,
    ended: false,
    chips: [],
    model: '',
    rewriteMs: 0,
    rewriting: false,
    error: '',
    keptReason: '',
    caughtUpMs: null,
    bridge: '',
    partial: '',
    transcript: [],
    missed: [],
    events: [],
    originals: new Map(),
    ...overrides,
  };
}

describe('setup and clock wording', () => {
  it('summarises points, must-say lines and approximate word count', () => {
    const words = Array.from({ length: 21 }, () => 'word').join(' ');
    const points = Array.from({ length: 5 }, (_, index) => ({
      id: 'p' + (index + 1), text: words, must: index === 0 || index === 3,
    }));
    expect(setupSummary(points)).toBe('5 points · 2 must-say · about 105 words');
  });

  it('describes the clock against the projected finish', () => {
    const ledger = { ...createLedger([{ id: 'p1', text: 'word '.repeat(75).trim(), must: true }], 60), elapsedSec: 20, paceWpm: 150 };
    expect(clockSummary(stateWith({ ledger }))).toBe('of 1:00 · on pace to finish 10 s early');
    expect(clockSummary(stateWith({ ledger }), 180)).toContain('of 1:00, was 3:00');
  });

  it('turns microphone state into a plain-language pill', () => {
    const ledger = { ...createLedger([{ id: 'p1', text: 'hello', must: true }], 60), paceWpm: 112 };
    const state = stateWith({ ledger });
    expect(listeningPill(state, '', false)).toBe('Listening · 112 words a minute');
    expect(listeningPill(state, 'waiting', false)).toBe('Listening · waiting for you');
    expect(listeningPill(state, 'restarting (session ended)', false)).toBe('Reconnecting microphone · 112 words a minute');
    expect(listeningPill(state, 'mic error: not-allowed', false)).toBe('Microphone error · 112 words a minute');
    expect(listeningPill(state, '', true)).toBe('Finished');
    expect(listeningPill({ ...state, paused: true }, '', false)).toBe('Listening · paused');
    expect(listeningPill({ ...state, paused: true }, 'waiting', false)).toBe('Listening · waiting for you');
  });

  it('shows the red banner only for blocked microphones or 30 seconds with no audio at all', () => {
    expect(liveBanner({ apiNotice: '', speechError: '', heardAudio: false, quietSec: 29 })).toBe('');
    expect(liveBanner({ apiNotice: '', speechError: '', heardAudio: false, quietSec: 30 }))
      .toContain('No audio detected yet');
    expect(liveBanner({ apiNotice: '', speechError: '', heardAudio: true, quietSec: 60 })).toBe('');
    expect(liveBanner({ apiNotice: '', speechError: 'Microphone permission was blocked.', heardAudio: false, quietSec: 0 }))
      .toBe('Microphone permission was blocked.');
  });
});

describe('live zones', () => {
  it('keeps shortened and dropped points in the coming-up list', () => {
    const points = [
      { id: 'p1', text: 'first point', must: true },
      { id: 'p2', text: 'second point', must: false },
      { id: 'p3', text: 'short third', must: false },
      { id: 'p4', text: 'fourth point', must: true },
      { id: 'p5', text: 'fifth point', must: false },
    ];
    let ledger = createLedger(points, 180);
    ledger = setPointText(ledger, 'p3', 'short third');
    ledger = markDropped(ledger, 'p5', 'must-say');
    const order = ['p1', 'p4', 'p2', 'p3'];
    const state = stateWith({
      ledger,
      frozen: ['first point', 'fourth point'],
      planned: plannedForDisplay(order, ledger, new Set(['p3'])),
      chips: chipsFor(ledger, order),
      originals: new Map([['p3', 'this was the original third point']]),
    });
    const items = comingUp(state);
    expect(items.map((item) => item.id)).toEqual(['p2', 'p3', 'p5']);
    expect(items[1]).toMatchObject({ kind: 'shortened', originalWords: 6, currentWords: 2 });
    expect(items[2]).toMatchObject({ kind: 'dropped', text: 'fifth point', dropReason: 'must-say' });
  });

  it('labels must-say states with plain words', () => {
    const ledger = createLedger([
      { id: 'p1', text: 'first', must: true },
      { id: 'p2', text: 'second', must: true },
      { id: 'p3', text: 'third', must: true },
    ], 60);
    const state = stateWith({
      ledger: { ...ledger, points: ledger.points.map((point, index) => ({ ...point, status: index === 0 ? 'said' : 'pending' })) },
      chips: [
        { id: 'p1', text: 'first', state: 'said' },
        { id: 'p2', text: 'second', state: 'scheduled' },
        { id: 'p3', text: 'third', state: 'at risk' },
      ],
    });
    const items = mustSayItems(state, new Map([['p1', 24]]));
    expect(items.map((item) => item.label)).toEqual([
      'Said at 0:24', 'Scheduled · time reserved', 'At risk',
    ]);
    expect(truncateWords('one two three four five six seven eight nine')).toBe('one two three four five six seven eight…');
    expect(items[0]).toMatchObject({ text: 'first', fullText: 'first' });
  });

  it('translates raw activity into plain language', () => {
    const state = stateWith({ rewriteMs: 2034 });
    expect(plainActivity('point said p1: hello', state)).toBe('Point 1 said');
    expect(plainActivity('bridge shown: a bridge', state)).toBe('Bridge written · 2,034 ms');
    expect(plainActivity('bridge shown: a bridge · model 900 ms · drift 3100 ms', state))
      .toBe('Bridge written · 0.9 s · shown 3.1 s after you drifted');
    const catchUpLedger = createLedger([
      { id: 'p1', text: 'one', must: true },
      { id: 'p2', text: 'two', must: false },
      { id: 'p3', text: 'three', must: true },
      { id: 'p4', text: 'four', must: false },
      { id: 'p5', text: 'five', must: false },
    ], 60);
    const catchUpState = stateWith({
      ledger: {
        ...catchUpLedger,
        points: catchUpLedger.points.map((point, index) =>
          index >= 3 ? { ...point, status: 'dropped' as const } : point),
      },
    });
    expect(plainActivity('catch-up applied (normal, 1 lines shortened, 500 ms, m); shortened: p3="x"; dropped: p4, p5', catchUpState))
      .toBe('Caught up: 1 line shortened, 2 dropped');
    expect(plainActivity("catch-up kept original (negation: p4 lost 'not')", state))
      .toBe("Rewrite rejected: it lost the word 'not'");
    expect(plainActivity('bridge skipped: repeats the next point', state))
      .toBe('Bridge skipped: repeats the next point');
    expect(plainActivity('Point 5 restored: there is time', state))
      .toBe('Point 5 restored: there is time');
  });

  it('uses time into the talk for activity entries', () => {
    const ledger = { ...createLedger([{ id: 'p1', text: 'hello', must: true }], 60), elapsedSec: 24 };
    const entry = convertEvent('20:06:32 · point said p1: hello', stateWith({ ledger }));
    expect(entry).toEqual({ time: '0:24', text: 'Point 1 said' });
  });

  it('sorts activity entries by timestamp, newest first', () => {
    const sorted = sortActivity([
      { time: '0:24', text: 'Point 1 said' },
      { time: '0:10', text: 'Bridge written' },
      { time: '1:02', text: 'Point 4 said' },
      { time: '0:24', text: 'Bridge written again' },
    ]);
    expect(sorted.map((entry) => entry.text)).toEqual([
      'Point 4 said', 'Point 1 said', 'Bridge written again', 'Bridge written',
    ]);
  });

  it('writes dropped notes for each reason and only invites a retry while time remains', () => {
    expect(dropNote('must-say', true)).toBe('Dropped to protect your must-say points. Say it anyway and it counts.');
    expect(dropNote('time', false)).toBe('Dropped: no time left.');
    expect(dropNote('catch-up', true)).toBe('Dropped to fit the time. Say it anyway and it counts.');
    expect(dropNote('time', false)).not.toContain('Say it anyway');
  });

  it('summarises the finished state', () => {
    const ledger = createLedger([
      { id: 'p1', text: 'first', must: true },
      { id: 'p2', text: 'second', must: false },
      { id: 'p3', text: 'third', must: false },
    ], 60);
    const points = ledger.points.map((point, index) => ({
      ...point,
      status: index === 0 ? 'said' as const : index === 1 ? 'said' as const : 'dropped' as const,
      credited: index < 2,
      finished: index < 2,
    }));
    const state = stateWith({ ledger: { ...ledger, points } });
    expect(finishedSummary(state)).toBe('Finished · 2 of 3 points said · 1 must-say said');
    expect(allPointsCovered(state)).toBe(true);
    expect(finishMetrics(state)).toMatchObject({ pointsSaid: 2, pointsTotal: 3, mustSaid: 1, mustTotal: 1 });
    expect(finishHeadline(state)).toMatch(/^Finished in 0:00 · 1:00 to spare$/);
  });

  it('counts shortened lines only when they were not dropped and names dropped points in the finish activity', () => {
    const points = Array.from({ length: 5 }, (_, index) => ({
      id: 'p' + (index + 1),
      text: 'original line ' + (index + 1),
      must: false,
    }));
    let ledger = createLedger(points, 60);
    for (const id of ['p2', 'p3', 'p4', 'p5']) {
      ledger = setPointText(ledger, id, 'short ' + id);
    }
    ledger = {
      ...ledger,
      points: ledger.points.map((point, index) => index < 3
        ? { ...point, status: 'said' as const, credited: true, finished: true }
        : { ...point, status: 'dropped' as const, dropReason: 'catch-up' as const }),
    };
    const originals = new Map(['p2', 'p3', 'p4', 'p5'].map((id) => [id, 'original ' + id]));
    const state = stateWith({ ledger, originals });
    expect(finishMetrics(state)).toMatchObject({
      pointsSaid: 3, pointsTotal: 5, linesShortened: 2, linesDropped: 2,
    });
    expect(completionActivity(state)).toBe('Finished: 3 of 5 points said, 2 dropped');

    const allSaid = {
      ...ledger,
      points: ledger.points.map((point) => ({ ...point, status: 'said' as const, credited: true, finished: true })),
    };
    expect(completionActivity(stateWith({ ledger: allSaid }))).toBe('All points covered');
  });
});
