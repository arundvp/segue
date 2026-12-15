import { pendingPoints, wordBudget, type Ledger } from './ledger.ts';
import { verifyPlan, type PlanLine } from './verifier.ts';

export interface PlanReply {
  text: string; model: string; ttftMs: number; totalMs: number; outputTokens: number;
}

export interface PlannerInput {
  ledger: Ledger;
  voiceSample: string[];
  currentPlan: PlanLine[];
  planUrl?: string;
  signal?: AbortSignal;
}

export interface PlanOutcome {
  lines: PlanLine[];
  kept: boolean;
  repaired: boolean;
  attempts: number;
  failure?: string;
  replies: PlanReply[];
}

const CANDIDATES = 3;

export function buildPrompt(input: PlannerInput): string {
  const { ledger } = input;
  const pending = pendingPoints(ledger).map(
    (point) => point.id + (point.must ? ' [must-say] ' : ' ') + point.text,
  );
  const spoken = ledger.spoken.length > 0 ? ledger.spoken.map((s) => '- ' + s) : ['- (nothing yet)'];
  const frozen =
    ledger.frozenLines.length > 0 ? ledger.frozenLines.map((s) => '- ' + s) : ['- (none)'];
  const voice = input.voiceSample.map((s) => '- ' + s);

  return [
    'You are rewriting the rest of a talk that is being given right now.',
    '',
    'Pending points (id, then text; [must-say] points cannot be dropped):',
    ...pending,
    '',
    'Last three sentences actually spoken:',
    ...spoken,
    '',
    'Frozen lines: the rewrite must follow them and must not repeat them:',
    ...frozen,
    '',
    'Word budget: ' + wordBudget(ledger) + ' words',
    'State: ' + ledger.state,
    '',
    "The speaker's voice, from their own notes (tone only; do not copy these sentences):",
    ...voice,
    '',
    'Write plain text, one sentence per line, each line starting with a tag and a pipe:',
    'bridge| a sentence that connects a tangent back to the talk',
    'p1| a sentence that covers point p1',
    'drop| p2',
    '',
    'Rules:',
    '- write only what the speaker says next; never comment on the plan, the process or the app',
    '- only one bridge line, only when the state is OFF_SCRIPT; it may refer to what was just said',
    '- the voice sample shows tone only; never copy its sentences into the plan',
    '- never invent names, numbers, quotes, events or details that are not in the points, spoken lines, frozen lines or voice sample',
    '- to reach the budget, restate and explain the points in more depth; do not add new information',
    '- total words are 85 to 105 percent of the word budget',
    '- every pending must-say point appears exactly once',
    '- never use the id of a point already said',
    '- a bridge line comes first only when the state is OFF_SCRIPT; no bridge otherwise',
    '- no sentence longer than 22 words; no markup and no stage directions',
    '- drop only points that are not must-say',
    'Blank lines are ignored; any line without a valid tag is a parse failure.',
  ].join('\n');
}

export type ParseResult = { lines: PlanLine[] } | { error: string };

export function parsePlan(text: string, ledger: Ledger): ParseResult {
  const ids = new Set(ledger.points.map((point) => point.id));
  const lines: PlanLine[] = [];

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
    if (tag === 'bridge') {
      lines.push({ kind: 'bridge', text: rest });
    } else if (tag === 'drop') {
      if (rest === '' || /\s/.test(rest)) {
        return { error: 'drop line needs exactly one point id: ' + line };
      }
      lines.push({ kind: 'drop', id: rest });
    } else if (ids.has(tag)) {
      lines.push({ kind: 'point', id: tag, text: rest });
    } else {
      return { error: 'unknown tag: ' + tag };
    }
  }

  return { lines };
}

function proseWords(lines: PlanLine[]): number {
  return lines.reduce(
    (total, line) => total + (line.kind === 'drop' ? 0 : line.text.split(/\s+/).filter(Boolean).length),
    0,
  );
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
  const replies = await Promise.all(
    Array.from({ length: CANDIDATES }, () => callPlan(url, prompt, input.signal)),
  );
  const budget = wordBudget(input.ledger);
  let best: { lines: PlanLine[]; distance: number } | null = null;
  let failure: string | null = null;

  for (const reply of replies) {
    const parsed = parsePlan(reply.text, input.ledger);
    if ('error' in parsed) {
      failure = failure ?? 'parse: ' + parsed.error;
      continue;
    }
    const verdict = verifyPlan(parsed.lines, input.ledger);
    if (!verdict.ok) {
      failure = failure ?? verdict.failed;
      continue;
    }
    const distance = Math.abs(proseWords(parsed.lines) - budget);
    if (best === null || distance < best.distance) {
      best = { lines: parsed.lines, distance };
    }
  }

  if (best !== null) {
    return { lines: best.lines, kept: false, repaired: false, attempts: CANDIDATES, replies };
  }

  const reason = failure ?? 'parse: no usable answer';
  const repair = await callPlan(
    url,
    prompt + '\n\nYour previous answer failed this check: ' + reason +
      '. Rewrite the plan so that it passes.',
    input.signal,
  );
  replies.push(repair);
  const parsed = parsePlan(repair.text, input.ledger);

  if ('error' in parsed) {
    return {
      lines: input.currentPlan, kept: true, repaired: true, replies,
      attempts: CANDIDATES + 1, failure: 'parse: ' + parsed.error,
    };
  }
  const verdict = verifyPlan(parsed.lines, input.ledger);
  if (verdict.ok) {
    return { lines: parsed.lines, kept: false, repaired: true, attempts: CANDIDATES + 1, replies };
  }
  return {
    lines: input.currentPlan, kept: true, repaired: true, replies,
    attempts: CANDIDATES + 1, failure: verdict.failed,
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
