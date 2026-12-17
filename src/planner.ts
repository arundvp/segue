import { countWords, pendingPoints, wordBudget, type Ledger } from './ledger.ts';
import { checkBridge, MINIMUM_BUDGET, type CatchUpCandidate, type CatchUpPoint, type Schedule } from './verifier.ts';
import { apiFetch } from './api.ts';
import { remainingCapacityWords } from './projection.ts';

export function schedule(ledger: Ledger, keepIds?: Set<string>): Schedule {
  const budget = remainingCapacityWords(ledger);
  const pending = pendingPoints(ledger);
  const order = pending.map((point) => point.id);
  const byId = new Map(pending.map((point) => [point.id, point]));
  let total = pending.reduce((sum, point) => sum + countWords(point.text), 0);

  for (let i = order.length - 1; i >= 0 && total > budget; i -= 1) {
    const point = byId.get(order[i]);
    if (!point || point.must || keepIds?.has(point.id)) {
      continue;
    }
    total -= countWords(point.text);
    order.splice(i, 1);
  }

  const kept = new Set(order);
  return {
    order,
    drops: pending.filter((point) => !kept.has(point.id)).map((point) => point.id),
  };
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

export interface BridgeReply {
  text: string;
  model: string;
  ttftMs: number;
  totalMs: number;
  outputTokens?: number;
  reasoningTokens?: number;
  contentTokens?: number;
}

export interface BridgeOutcome extends BridgeReply {
  ok: boolean;
  failure?: string;
}

export function buildBridgePrompt(spoken: string[], nextText: string): string {
  return [
    'You write one bridge sentence for a speaker who has drifted off script.',
    'Last finalized sentences spoken:',
    ...spoken.map((line) => '- ' + line),
    'Next point to reach: ' + nextText,
    'Write one sentence, at most 22 words.',
    'Acknowledge the tangent in a few words, then hand back to the next point topic, for example: "...which brings me back to <topic>".',
    'Use ordinary connecting words freely, but do not introduce new names, numbers or facts that are not in the next point or the spoken lines.',
    'Do not repeat or copy the next point word for word, and never end with a trailing dash or hyphen.',
    'Reply with the sentence only.',
  ].join('\n');
}

export type ReasoningEffort = 'none' | 'low';
let preferredReasoning: ReasoningEffort = 'none';

export function resetReasoningPreference(): void {
  preferredReasoning = 'none';
}

export function getReasoningPreference(): ReasoningEffort {
  return preferredReasoning;
}

async function postPlan(input: {
  prompt: string;
  maxTokens: number;
  planUrl?: string;
  signal?: AbortSignal;
}): Promise<Response> {
  const send = (reasoningEffort: ReasoningEffort): Promise<Response> =>
    apiFetch(input.planUrl ?? '/plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: input.prompt,
        reasoning_effort: reasoningEffort,
        max_tokens: input.maxTokens,
      }),
      signal: input.signal,
    });
  const first = await send(preferredReasoning);
  if (first.status === 400 && preferredReasoning === 'none') {
    preferredReasoning = 'low';
    return send('low');
  }
  return first;
}

export async function requestBridge(input: {
  ledger: Ledger;
  spoken: string[];
  nextText: string;
  planUrl?: string;
  signal?: AbortSignal;
}): Promise<BridgeOutcome> {
  const response = await postPlan({
    prompt: buildBridgePrompt(input.spoken, input.nextText),
    maxTokens: 120,
    planUrl: input.planUrl,
    signal: input.signal,
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error('bridge request failed (' + response.status + '): ' + detail);
  }
  const reply = (await response.json()) as BridgeReply;
  const verdict = checkBridge(reply.text, input.ledger, input.spoken, input.nextText);
  return { ...reply, ok: verdict === 'pass', failure: verdict === 'pass' ? undefined : verdict };
}
export interface CatchUpReply {
  candidate: CatchUpCandidate;
  model: string;
  ttftMs: number;
  totalMs: number;
  outputTokens: number;
  reasoningTokens?: number;
  contentTokens?: number;
}

export function buildCatchUpPrompt(points: CatchUpPoint[], budget: number, failures: string[] = []): string {
  const repair = failures.length > 0
    ? [
        'A previous attempt failed verification:',
        ...failures.map((failure) => '- ' + failure),
        'Return a corrected set that fixes every failure above.',
      ]
    : [];
  if (budget < MINIMUM_BUDGET) {
    return [
      'Shorten each must-say teleprompter point so the speaker can catch up to the clock.',
      'Minimum mode: optional points are dropped by plain code.',
      'Points (id | must-say | words | text):',
      ...points.map((point) => point.id + ' | ' + (point.must ? 'must-say' : 'optional') + ' | ' + point.words + ' | ' + point.text),
      'Reply with one line per point in this form:',
      'p3| shortened sentence',
      'Rules:',
      '- Keep the speaker\'s own words where possible.',
      '- Keep every number and name from the original point.',
      '- Never add facts, names or numbers.',
      '- Write a full spoken sentence, with no semicolons.',
      '- At most 60% of the original point\'s words, and never fewer words than needed to keep every number.',
      '- Never drop a must-say point.',
      '- Reply with the lines only.',
      ...repair,
    ].join('\n');
  }
  return [
    'Shorten the remaining teleprompter points so the speaker can catch up to the clock.',
    'Word budget: ' + budget + ' words total.',
    'Points (id | must-say | words | text):',
    ...points.map((point) => point.id + ' | ' + (point.must ? 'must-say' : 'optional') + ' | ' + point.words + ' | ' + point.text),
    'Reply with one line per point in one of these forms:',
    'p3| shortened sentence',
    'drop| p5',
    'Rules:',
    '- Keep the speaker\'s own words where possible.',
    '- Keep every number and name from the original point.',
    '- Never add facts, names or numbers.',
    '- Write a full spoken sentence, with no semicolons.',
    '- Each line must be no longer than its original point.',
    '- The total words across shortened lines must be at or under the budget.',
    '- Never drop a must-say point.',
    '- Reply with the lines only.',
    ...repair,
  ].join('\n');
}

export function parseCatchUpReply(text: string): CatchUpCandidate {
  const lines: CatchUpCandidate['lines'] = [];
  const drops: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('`')) continue;
    const match = /^([A-Za-z0-9_-]+)\s*\|\s*(.*)$/.exec(line);
    if (!match) continue;
    const id = match[1].trim();
    const rest = match[2].trim();
    if (id.toLowerCase() === 'drop') {
      for (const token of rest.split(/[\s,]+/).filter(Boolean)) drops.push(token);
    } else if (rest) {
      lines.push({ id, text: rest });
    }
  }
  return { lines, drops };
}

export function tokensPerSecond(outputTokens: number, totalMs: number): number {
  return totalMs > 0 ? Math.round((outputTokens / (totalMs / 1000)) * 10) / 10 : 0;
}

export async function requestCatchUpCandidate(input: {
  points: CatchUpPoint[];
  budget: number;
  failures?: string[];
  planUrl?: string;
  signal?: AbortSignal;
}): Promise<CatchUpReply> {
  const response = await postPlan({
    prompt: buildCatchUpPrompt(input.points, input.budget, input.failures),
    maxTokens: 60 * input.points.length + 100,
    planUrl: input.planUrl,
    signal: input.signal,
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error('catch-up request failed (' + response.status + ')' + (detail ? ': ' + detail : ''));
  }
  const reply = (await response.json()) as {
    text: string;
    model: string;
    ttftMs: number;
    totalMs: number;
    outputTokens?: number;
    reasoningTokens?: number;
    contentTokens?: number;
  };
  return {
    candidate: parseCatchUpReply(reply.text),
    model: reply.model,
    ttftMs: reply.ttftMs,
    totalMs: reply.totalMs,
    outputTokens: reply.outputTokens ?? 0,
    reasoningTokens: reply.reasoningTokens ?? 0,
    contentTokens: reply.contentTokens ?? Math.max(0, (reply.outputTokens ?? 0) - (reply.reasoningTokens ?? 0)),
  };
}
