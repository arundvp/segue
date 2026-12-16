import { countWords, pendingPoints, wordBudget, type Ledger } from './ledger.ts';
import { checkBridge, type Schedule } from './verifier.ts';

export function schedule(ledger: Ledger): Schedule {
  const budget = wordBudget(ledger);
  const pending = pendingPoints(ledger);
  const order = pending.map((point) => point.id);
  const byId = new Map(pending.map((point) => [point.id, point]));
  let total = pending.reduce((sum, point) => sum + countWords(point.text), 0);

  for (let i = order.length - 1; i >= 0 && total > budget; i -= 1) {
    const point = byId.get(order[i]);
    if (!point || point.must) {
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

export async function requestBridge(input: {
  ledger: Ledger;
  spoken: string[];
  nextText: string;
  planUrl?: string;
  signal?: AbortSignal;
}): Promise<BridgeOutcome> {
  const response = await fetch(input.planUrl ?? '/plan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: buildBridgePrompt(input.spoken, input.nextText) }),
    signal: input.signal,
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error('bridge request failed (' + response.status + '): ' + detail);
  }
  const reply = (await response.json()) as BridgeReply;
  const verdict = checkBridge(reply.text, input.ledger, input.spoken);
  return { ...reply, ok: verdict === 'pass', failure: verdict === 'pass' ? undefined : verdict };
}
