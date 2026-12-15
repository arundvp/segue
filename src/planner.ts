import { countWords, pendingPoints, wordBudget, type Ledger } from './ledger.ts';
import { verifySchedule, type Schedule } from './verifier.ts';

export interface PlanReply {
  text: string;
  model: string;
  ttftMs: number;
  totalMs: number;
  outputTokens: number;
}

export interface PlannerInput {
  ledger: Ledger;
  planUrl?: string;
  signal?: AbortSignal;
}

export interface PlanOutcome {
  schedule: Schedule;
  kept: boolean;
  repaired: boolean;
  attempts: number;
  failure?: string;
  replies: PlanReply[];
}

const EMPTY: Schedule = { order: [], drops: [] };

export function buildPrompt(input: PlannerInput): string {
  const { ledger } = input;
  const pending = pendingPoints(ledger).map(
    (point) => point.id + (point.must ? ' [must-say] ' : ' ') +
      '(' + countWords(point.text) + ' words) ' + point.text,
  );

  return [
    'You schedule the remaining points of a talk that is being given right now.',
    '',
    'Pending points:',
    ...pending,
    '',
    'Word budget: ' + wordBudget(ledger) + ' words. The points you plan may not exceed it.',
    'State: ' + ledger.state,
    '',
    'Reply with exactly two lines and nothing else:',
    'plan| the pending point ids in the order to speak them',
    'drop| ids left out to save time (optional; never a [must-say] point)',
    '',
    'Never invent or change any words. Every pending point appears exactly once',
    'across the two lines. You choose order and drops only.',
  ].join('\n');
}

export type ParseResult = { schedule: Schedule } | { error: string };

export function parsePlan(text: string, ledger: Ledger): ParseResult {
  const pending = new Set(pendingPoints(ledger).map((point) => point.id));
  let order: string[] | null = null;
  const drops: string[] = [];

  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '') {
      continue;
    }
    const bar = line.indexOf('|');
    if (bar < 0) {
      return { error: 'line without a tag: ' + line };
    }
    const tag = line.slice(0, bar).trim();
    const rest = line.slice(bar + 1).trim();
    if (tag === 'plan') {
      if (order !== null) {
        return { error: 'more than one plan line' };
      }
      order = rest.split(/\s+/).filter(Boolean);
    } else if (tag === 'drop') {
      drops.push(...rest.split(/\s+/).filter(Boolean));
    } else {
      return { error: 'unknown tag: ' + tag };
    }
  }

  if (order === null) {
    return { error: 'missing plan line' };
  }
  const rank = new Map(ledger.points.map((point, index) => [point.id, index]));
  order.sort((a, b) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0));
  const seen = new Set<string>();
  for (const id of [...order, ...drops]) {
    if (!pending.has(id)) {
      return { error: 'id is not pending: ' + id };
    }
    if (seen.has(id)) {
      return { error: 'id appears twice: ' + id };
    }
    seen.add(id);
  }
  return { schedule: { order, drops } };
}

async function callPlan(url: string, prompt: string, signal?: AbortSignal): Promise<PlanReply> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt }),
    signal,
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error('plan request failed (' + response.status + '): ' + detail);
  }
  return (await response.json()) as PlanReply;
}

export async function plan(input: PlannerInput): Promise<PlanOutcome> {
  const url = input.planUrl ?? '/plan';
  const prompt = buildPrompt(input);
  const replies = [await callPlan(url, prompt, input.signal)];
  const first = parsePlan(replies[0].text, input.ledger);
  let reason: string;
  if ('error' in first) {
    reason = 'parse: ' + first.error;
  } else {
    const verdict = verifySchedule(first.schedule, input.ledger);
    if (verdict.ok) {
      return { schedule: first.schedule, kept: false, repaired: false, attempts: 1, replies };
    }
    reason = verdict.failed;
  }
  const repair = await callPlan(
    url,
    prompt + '\n\nYour previous answer failed: ' + reason + '. Reply again with corrected plan and drop lines.',
    input.signal,
  );
  replies.push(repair);
  const second = parsePlan(repair.text, input.ledger);
  if ('error' in second) {
    return { schedule: EMPTY, kept: true, repaired: true, attempts: 2, failure: 'parse: ' + second.error, replies };
  }
  const verdict2 = verifySchedule(second.schedule, input.ledger);
  if (verdict2.ok) {
    return { schedule: second.schedule, kept: false, repaired: true, attempts: 2, replies };
  }
  return { schedule: EMPTY, kept: true, repaired: true, attempts: 2, failure: verdict2.failed, replies };
}

export function shouldRewrite(previous: Ledger, next: Ledger): boolean {
  const became = next.state !== previous.state;
  if (became && (next.state === 'OFF_SCRIPT' || next.state === 'SKIPPED')) {
    return true;
  }
  const before = wordBudget(previous);
  const after = wordBudget({ ...next, elapsedSec: previous.elapsedSec });
  if (before <= 0) {
    return after > 0;
  }
  return Math.abs(after - before) / before > 0.1;
}
