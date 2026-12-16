import type { PointInput } from './ledger.ts';

export const DEMO_TARGET_SEC = 180;

export const DEMO_POINTS: PointInput[] = [
  {
    id: 'p1',
    text: 'Last quarter our onboarding took nine days, and every team knew that was too slow for the new customers joining us.',
    must: true,
  },
  {
    id: 'p2',
    text: 'The support team wrote down every step a new customer had to take, then compared notes with sales and customer success.',
    must: false,
  },
  {
    id: 'p3',
    text: 'They found three forms that asked for the same company details, plus two approval emails nobody had read in over a year.',
    must: false,
  },
  {
    id: 'p4',
    text: 'We cut the steps from fourteen to five and the time from nine days to two, without removing a single security check.',
    must: true,
  },
  {
    id: 'p5',
    text: 'Next quarter we want to bring it under one day and keep the handover clear for every team that joins.',
    must: false,
  },
];
