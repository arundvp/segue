import { countWords, markDropped, setPointText, pendingPoints, type Ledger, type Point } from './ledger.ts';
import { initialAlignState, type AlignState, type ScriptWord } from './aligner.ts';
import { tokensPerSecond, type CatchUpReply } from './planner.ts';
import { catchUpMode, selectCatchUp, type CatchUpCandidate, type CatchUpFailure, type CatchUpMode, type CatchUpPoint } from './verifier.ts';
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
): { ledger: Ledger; orderIds: string[]; frozen: string[]; shortened: string[]; lines: Array<{ id: string; text: string }>; dropped: string[] } {
  let next = ledger;
  const lineById = new Map(candidate.lines.map((line) => [line.id, line.text]));
  const kept = eligible.filter((point) => lineById.has(point.id));
  const keptIds = new Set(kept.map((point) => point.id));
  const dropped: string[] = [];
  for (const id of dropIds) {
    next = markDropped(next, id);
    dropped.push(id);
  }
  for (const point of eligible) {
    if (!keptIds.has(point.id)) {
      next = markDropped(next, point.id);
      dropped.push(point.id);
    }
  }
  const shortened: string[] = [];
  const lines: Array<{ id: string; text: string }> = [];
  for (const point of kept) {
    const text = lineById.get(point.id)!;
    if (!originals.has(point.id)) originals.set(point.id, point.text);
    next = setPointText(next, point.id, text);
    shortened.push(point.id);
    lines.push({ id: point.id, text });
  }
  const frozen = frozenIds.map((id) => next.points.find((point) => point.id === id)?.text ?? '');
  const orderIds = [...frozenIds, ...kept.map((point) => point.id)];
  return { ledger: next, orderIds, frozen, shortened, lines, dropped: [...new Set(dropped)] };
}

export function rewindAlign(next: ScriptWord[], previous: ScriptWord[], position: number): AlignState {
  const pointId = previous[position]?.pointId ?? previous[position - 1]?.pointId;
  const start = pointId ? next.findIndex((word) => word.pointId === pointId) : -1;
  return start >= 0 ? { position: start, unmatched: 0, recent: [], matched: [] } : initialAlignState();
}

export type CatchUpFn = (input: { points: CatchUpPoint[]; budget: number; failures?: string[] }) => Promise<CatchUpReply>;

export function logCatchUpReply(reply: CatchUpReply, log: (line: string) => void): void {
  log(JSON.stringify({
    model: reply.model, ttftMs: reply.ttftMs, totalMs: reply.totalMs,
    outputTokens: reply.outputTokens, tokensPerSecond: tokensPerSecond(reply.outputTokens, reply.totalMs),
  }));
}

export function logCatchUpFailures(failures: CatchUpFailure[], log: (line: string) => void): void {
  for (const failure of failures) {
    log(JSON.stringify({ check: failure.check, pointId: failure.pointId ?? '', token: failure.token ?? '', message: failure.message }));
  }
}

export async function runCatchUpSet(
  input: { points: CatchUpPoint[]; budget: number },
  ledger: Ledger,
  fn: CatchUpFn,
  log: (line: string) => void,
): Promise<{ ok: true; candidate: CatchUpCandidate; reply: CatchUpReply | undefined } | { ok: false; reason: string; failures: string[] }> {
  const settled = await Promise.allSettled([0, 1, 2].map(() => fn(input)));
  const replies: CatchUpReply[] = [];
  for (const item of settled) {
    if (item.status !== 'fulfilled') continue;
    logCatchUpReply(item.value, log);
    replies.push(item.value);
  }
  const selection = selectCatchUp(replies.map((reply) => reply.candidate), ledger, input.points, input.budget);
  logCatchUpFailures(selection.failures, log);
  if (!selection.ok) {
    const messages = [...new Set(selection.failures.map((failure) => failure.message))];
    return { ok: false, reason: messages.length ? messages.join('; ') : 'error', failures: messages };
  }
  return { ok: true, candidate: selection.candidate, reply: replies.find((reply) => reply.candidate === selection.candidate) };
}

export type CatchUpRunOutcome =
  | { ok: true; candidate: CatchUpCandidate; reply: CatchUpReply | undefined; repaired: boolean }
  | { ok: false; reason: string; repaired: boolean; failures: string[] };

export async function runCatchUpWithRepair(
  input: { points: CatchUpPoint[]; budget: number },
  ledger: Ledger,
  fn: CatchUpFn,
  log: (line: string) => void,
): Promise<CatchUpRunOutcome> {
  const first = await runCatchUpSet(input, ledger, fn, log);
  if (first.ok) {
    return { ok: true, candidate: first.candidate, reply: first.reply, repaired: false };
  }
  const repairReply = await fn({ ...input, failures: first.failures });
  logCatchUpReply(repairReply, log);
  const selection = selectCatchUp([repairReply.candidate], ledger, input.points, input.budget);
  logCatchUpFailures(selection.failures, log);
  if (selection.ok) {
    return { ok: true, candidate: selection.candidate, reply: repairReply, repaired: true };
  }
  const messages = [...new Set(selection.failures.map((failure) => failure.message))];
  return { ok: false, repaired: true, reason: messages.length ? messages.join('; ') : first.reason, failures: messages };
}
export interface CatchUpRequestInput {
  eligible: CatchUpPoint[];
  dropIds: string[];
  budget: number;
  mode: CatchUpMode;
}

export function catchUpRequest(
  ledger: Ledger,
  order: string[],
  frozen: string[],
  originals: Map<string, string>,
): CatchUpRequestInput {
  const allPoints = afterFrozenPoints(ledger, order);
  const frozenTexts = displayedFrozenTexts(ledger, order, frozen);
  const budget = afterFrozenBudget(ledger, frozenTexts);
  const mode = catchUpMode(budget);
  const modelPoints = mode === 'minimum' ? allPoints.filter((point) => point.must) : allPoints;
  const eligible = catchUpPoints(modelPoints, originals);
  const dropIds = mode === 'minimum'
    ? allPoints.filter((point) => !point.must).map((point) => point.id)
    : [];
  return { eligible, dropIds, budget, mode };
}
export function catchUpAppliedEvent(
  mode: string,
  applied: { shortened: number; lines: Array<{ id: string; text: string }>; dropped: string[] },
  ms: number,
  model: string,
  label = 'catch-up applied',
): string {
  const shortened = applied.lines
    .map((line) => line.id + '="' + line.text + '"')
    .join('; ');
  const dropped = applied.dropped.length > 0 ? '; dropped: ' + applied.dropped.join(', ') : '';
  return label + ' (' + mode + ', ' + applied.shortened + ' lines shortened, ' + ms + ' ms, ' + (model || 'unknown') + ')' +
    (shortened ? '; shortened: ' + shortened : '') + dropped;
}