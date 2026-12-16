import { countWords, markDropped, setPointText, pendingPoints, type Ledger, type Point } from './ledger.ts';
import { initialAlignState, type AlignState, type ScriptWord } from './aligner.ts';
import { tokensPerSecond, type CatchUpReply } from './planner.ts';
import { selectCatchUp, type CatchUpCandidate, type CatchUpPoint } from './verifier.ts';
import { FROZEN_COUNT } from './view.ts';

export function currentFrozenIds(ledger: Ledger, order: string[]): string[] {
  const pending = pendingPoints(ledger);
  const ids = order.length ? order : pending.map((point) => point.id);
  return ids.slice(0, FROZEN_COUNT);
}

export function displayedFrozenTexts(ledger: Ledger, order: string[], frozen: string[]): string[] {
  if (order.length) return frozen;
  return pendingPoints(ledger).slice(0, FROZEN_COUNT).map((point) => point.text);
}

export function afterFrozenPoints(ledger: Ledger, order: string[]): Point[] {
  const pending = pendingPoints(ledger);
  const byId = new Map(pending.map((point) => [point.id, point]));
  const ids = order.length ? order : pending.map((point) => point.id);
  return ids.slice(FROZEN_COUNT).map((id) => byId.get(id)).filter((point): point is Point => point !== undefined);
}


export function afterFrozenBudget(ledger: Ledger, frozenTexts: string[]): number {
  const minutesLeft = Math.max(0, (ledger.targetSec - ledger.elapsedSec) / 60);
  const frozenWords = frozenTexts.reduce((total, text) => total + countWords(text), 0);
  return Math.max(0, Math.round(ledger.paceWpm * minutesLeft) - frozenWords);
}

export function afterFrozenWords(ledger: Ledger, order: string[]): number {
  return afterFrozenPoints(ledger, order).reduce((total, point) => total + countWords(point.text), 0);
}

export function catchUpPoints(points: Point[], originals: Map<string, string>): CatchUpPoint[] {
  return points.map((point) => {
    const text = originals.get(point.id) ?? point.text;
    return { id: point.id, text, must: point.must, words: countWords(text) };
  });
}

export function applyCatchUpToLedger(
  ledger: Ledger,
  eligible: CatchUpPoint[],
  candidate: CatchUpCandidate,
  originals: Map<string, string>,
  frozenIds: string[],
  dropIds: string[] = [],
): { ledger: Ledger; orderIds: string[]; frozen: string[]; shortened: string[] } {
  let next = ledger;
  const lineById = new Map(candidate.lines.map((line) => [line.id, line.text]));
  const kept = eligible.filter((point) => lineById.has(point.id));
  const keptIds = new Set(kept.map((point) => point.id));
  for (const id of dropIds) next = markDropped(next, id);
  for (const point of eligible) {
    if (!keptIds.has(point.id)) next = markDropped(next, point.id);
  }
  const shortened: string[] = [];
  for (const point of kept) {
    const text = lineById.get(point.id)!;
    if (!originals.has(point.id)) originals.set(point.id, point.text);
    next = setPointText(next, point.id, text);
    shortened.push(point.id);
  }
  const frozen = frozenIds.map((id) => next.points.find((point) => point.id === id)?.text ?? '');
  const orderIds = [...frozenIds, ...kept.map((point) => point.id)];
  return { ledger: next, orderIds, frozen, shortened };
}

export function rewindAlign(next: ScriptWord[], previous: ScriptWord[], position: number): AlignState {
  const pointId = previous[position]?.pointId ?? previous[position - 1]?.pointId;
  const start = pointId ? next.findIndex((word) => word.pointId === pointId) : -1;
  return start >= 0 ? { position: start, unmatched: 0, recent: [], matched: [] } : initialAlignState();
}

export async function runCatchUpSet(
  input: { points: CatchUpPoint[]; budget: number },
  ledger: Ledger,
  fn: (input: { points: CatchUpPoint[]; budget: number }) => Promise<CatchUpReply>,
  log: (line: string) => void,
): Promise<{ ok: true; candidate: CatchUpCandidate; reply: CatchUpReply | undefined } | { ok: false; reason: string }> {
  const settled = await Promise.allSettled([0, 1, 2].map(() => fn(input)));
  const replies: CatchUpReply[] = [];
  for (const item of settled) {
    if (item.status !== 'fulfilled') continue;
    const reply = item.value;
    log(JSON.stringify({
      model: reply.model, ttftMs: reply.ttftMs, totalMs: reply.totalMs,
      outputTokens: reply.outputTokens, tokensPerSecond: tokensPerSecond(reply.outputTokens, reply.totalMs),
    }));
    replies.push(reply);
  }
  const selection = selectCatchUp(replies.map((reply) => reply.candidate), ledger, input.points, input.budget);
  for (const failure of selection.failures) {
    log(JSON.stringify({ check: failure.check, pointId: failure.pointId ?? '', token: failure.token ?? '', message: failure.message }));
  }
  if (!selection.ok) {
    const messages = [...new Set(selection.failures.map((failure) => failure.message))];
    return { ok: false, reason: messages.length ? messages.join('; ') : 'error' };
  }
  return { ok: true, candidate: selection.candidate, reply: replies.find((reply) => reply.candidate === selection.candidate) };
}