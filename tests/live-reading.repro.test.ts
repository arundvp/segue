// Reproduces two failures seen in live runs. A simulated speaker reads at 160 wpm
// and always reads the line Segue shows as current. Do not weaken these tests:
// change the session logic until they pass.
import { describe, expect, it } from 'vitest';
import { Session } from '../src/session';

const P = [
  { id: 'p1', text: 'Last quarter our onboarding took nine days from signup to first use, and every team in the company knew that was far too slow for a product people expect to try the same afternoon.' },
  { id: 'p2', text: 'The support team sat down with twelve new customers and wrote out every single step they had to take, including the ones nobody on our side remembered were still there.' },
  { id: 'p3', text: 'They found three separate forms that asked for the same company details in slightly different words, and two approval emails that no one had read in more than a year.' },
  { id: 'p4', text: 'We cut the steps from fourteen to five and the time from nine days to two, and we did not remove a single security check to get there.' },
  { id: 'p5', text: 'Next quarter we want to bring it under one day, starting with the forty percent of customers who sign up through a partner and already have verified accounts.' },
];
const BRIDGE = 'Good tangent on the duplicate forms, which brings me back to the approval emails no one has read.';
const TANGENT = 'by the way thank you everyone for joining today I know December is a busy month and I appreciate you making the time';
const clean = (text: string) => text.replace(/[.,]/g, '').split(/\s+/).filter(Boolean);

function speaker(slotSec: number, must: string[]) {
  let now = 0;
  let t = 0;
  const points = P.map((point) => ({ ...point, must: must.includes(point.id) }));
  const session = new Session(points as never, slotSec, {
    now: () => now,
    log: () => {},
    catchUpFn: async () => { throw new Error('no model in this test'); },
    bridgeFn: async () => ({ ok: true, text: BRIDGE, model: 'stub', ttftMs: 1, totalMs: 900, outputTokens: 20 }),
  } as never);
  const step = async () => {
    t += 0.25;
    now = t * 1000;
    if (Math.abs(t - Math.round(t)) < 1e-9) session.tick(1);
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const say = async (text: string, wpm = 160) => {
    const perStep = wpm / 60 / 4;
    let acc = 0;
    for (const word of clean(text)) {
      acc += 1;
      session.hear([word]);
      while (acc >= perStep) { acc -= perStep; await step(); }
    }
  };
  const wait = async (sec: number) => { for (let i = 0; i < sec * 4; i += 1) await step(); };
  const currentLine = () => session.state.frozen[0] ?? '';
  // Read whatever is shown as current until the talk ends. Returns the line the
  // session stayed on after the speaker had already read it, or '' if none.
  const readToEnd = async (): Promise<string> => {
    let last = '';
    for (let guard = 0; guard < 8; guard += 1) {
      const line = currentLine();
      if (!line || session.state.ended) return '';
      if (line === last) {
        await wait(3);
        if (currentLine() === last && !session.state.ended) return last;
        continue;
      }
      last = line;
      await say(line);
      await wait(0.5);
    }
    return '';
  };
  const events = () => session.state.events.map((event) => event.replace(/^\d\d:\d\d:\d\d · /, ''));
  const status = (id: string) => (session.state.ledger.points as Array<{ id: string; status: string }>).find((point) => point.id === id)?.status;
  return { session, say, wait, readToEnd, events, status, currentLine };
}

describe('a speaker who reads the current line is never stuck or called off script', () => {
  for (const must of [['p1', 'p4'], ['p1', 'p3']]) {
    it('cut 60 seconds after line 1, must-say ' + must.join(' and '), async () => {
      const s = speaker(120, must);
      await s.say(P[0].text);
      s.session.cutTarget(60);
      await s.wait(2);
      const stuckOn = await s.readToEnd();
      await s.wait(2);
      const events = s.events();
      expect(stuckOn, 'the current line stayed on screen after the speaker read it').toBe('');
      for (const id of must) expect(s.status(id), id + ' is must-say and was read').toBe('said');
      expect(events.filter((event) => /bridge shown/i.test(event)), 'no bridge: the speaker never left the script').toEqual([]);
      expect(events.filter((event) => /off script/i.test(event)), 'never flagged off script').toEqual([]);
      expect(s.session.state.ledger.state).not.toBe('OFF_SCRIPT');
    });
  }

  it('one tangent gives one bridge, even when the speaker reads the bridge aloud', async () => {
    const s = speaker(180, ['p1', 'p3']);
    await s.say(P[0].text);
    await s.wait(0.5);
    await s.say(P[1].text);
    await s.wait(0.5);
    await s.say(TANGENT);
    await s.wait(4);
    expect(s.currentLine(), 'a tangent does not move the current line: line 3 is still next to read').toBe(P[2].text);
    expect(s.status('p3'), 'line 3 was not said or skipped by the tangent').toBe('pending');
    await s.say(BRIDGE);
    await s.wait(0.3);
    const stuckOn = await s.readToEnd();
    await s.wait(2);
    const bridges = s.events().filter((event) => /bridge shown/i.test(event));
    expect(bridges.length, 'exactly one bridge for one tangent').toBe(1);
    expect(stuckOn).toBe('');
    for (const point of P) expect(s.status(point.id), point.id).toBe('said');
  });
});
