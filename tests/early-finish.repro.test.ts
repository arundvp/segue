// Reproduces a failure seen in live runs: Segue drops a line that would fit and
// ends the talk with a lot of time left. Do not weaken this test: change the
// session logic until it passes.
import { expect, it } from 'vitest';
import { Session } from '../src/session';

const P = [
  { id: 'p1', text: 'Last quarter our onboarding took nine days from signup to first use, and every team in the company knew that was far too slow for a product people expect to try the same afternoon.' },
  { id: 'p2', text: 'The support team sat down with twelve new customers and wrote out every single step they had to take, including the ones nobody on our side remembered were still there.' },
  { id: 'p3', text: 'They found three separate forms that asked for the same company details in slightly different words, and two approval emails that no one had read in more than a year.' },
  { id: 'p4', text: 'We cut the steps from fourteen to five and the time from nine days to two, and we did not remove a single security check to get there.' },
  { id: 'p5', text: 'Next quarter we want to bring it under one day, starting with the forty percent of customers who sign up through a partner and already have verified accounts.' },
];
const clean = (text: string) => text.replace(/[.,]/g, '').split(/\s+/).filter(Boolean);

it('does not drop a line that fits or end the talk early after long pauses', async () => {
  // 2-minute slot, must-say p1 and p3. The speaker talks at 120 wpm with a
  // 25 s pause after line 1 and a 20 s pause after line 2.
  let now = 0;
  let t = 0;
  const session = new Session(P.map((point) => ({ ...point, must: point.id === 'p1' || point.id === 'p3' })) as never, 120, {
    now: () => now,
    log: () => {},
    catchUpFn: async () => { throw new Error('no model in this test'); },
    bridgeFn: async () => ({ ok: true, text: 'Back to the forms.', model: 'stub', ttftMs: 1, totalMs: 900 }),
  } as never);
  const step = async () => {
    t += 0.25;
    now = t * 1000;
    if (Math.abs(t - Math.round(t)) < 1e-9) session.tick(1);
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const say = async (text: string) => {
    let acc = 0;
    for (const word of clean(text)) {
      acc += 1;
      session.hear([word]);
      while (acc >= 120 / 240) { acc -= 120 / 240; await step(); }
    }
  };
  const wait = async (sec: number) => { for (let i = 0; i < sec * 4; i += 1) await step(); };
  const status = (id: string) => (session.state.ledger.points as Array<{ id: string; status: string }>).find((point) => point.id === id)?.status;

  await say(P[0].text);
  await wait(25);
  await say(P[1].text);
  await wait(20);
  await say(P[2].text);
  await wait(3);

  // About 95 s have passed, so about 25 s remain. Line 4 is 28 words, which is
  // 14 s at this speaker's 120 wpm. It fits, so it must still be offered.
  const secondsLeft = 120 - t;
  expect(secondsLeft).toBeGreaterThan(20);
  expect(status('p3')).toBe('said');
  expect(session.state.ended, 'the talk ended with ' + Math.round(secondsLeft) + ' s left and a line that fits').toBeFalsy();
  expect(status('p4'), 'line 4 fits in the time left').toBe('pending');
  expect(session.state.frozen[0]).toBe(P[3].text);

  await say(P[3].text);
  await wait(3);
  expect(status('p4')).toBe('said');
});
