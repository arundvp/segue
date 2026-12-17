import { countWords, type Ledger } from './ledger.ts';
import { tokensPerSecond, type CatchUpReply } from './planner.ts';
import {
  catchUpCapFor,
  evaluateCatchUpCandidate,
  type CatchUpCandidate,
  type CatchUpFailure,
  type CatchUpLine,
  type CatchUpPoint,
} from './verifier.ts';

export type CatchUpFn = (input: { points: CatchUpPoint[]; budget: number; failures?: string[] }) => Promise<CatchUpReply>;

export function logCatchUpReply(reply: CatchUpReply, log: (line: string) => void): void {
  const reasoningTokens = reply.reasoningTokens ?? 0;
  log(JSON.stringify({
    model: reply.model, ttftMs: reply.ttftMs, totalMs: reply.totalMs,
    outputTokens: reply.outputTokens, reasoningTokens,
    contentTokens: reply.contentTokens ?? Math.max(0, reply.outputTokens - reasoningTokens),
    tokensPerSecond: tokensPerSecond(reply.outputTokens, reply.totalMs),
  }));
}

export function logCatchUpFailures(failures: CatchUpFailure[], log: (line: string) => void): void {
  for (const failure of failures) {
    log(JSON.stringify({ check: failure.check, pointId: failure.pointId ?? '', token: failure.token ?? '', message: failure.message }));
  }
}

interface AcceptedLine {
  line: CatchUpLine;
  words: number;
  reply: CatchUpReply;
  order: number;
}

interface FirstSetResult {
  best: Map<string, AcceptedLine>;
  failedPoints: CatchUpPoint[];
  messages: string[];
  replies: CatchUpReply[];
}

function failureForPoint(point: CatchUpPoint, failures: CatchUpFailure[]): CatchUpFailure | undefined {
  const matching = failures.filter((failure) => failure.pointId === point.id);
  if (matching.length === 0) return undefined;
  const budgetFailures = matching.filter((failure) => failure.check === 'budget');
  if (budgetFailures.length > 0) {
    return budgetFailures.reduce((best, failure) => {
      const bestCount = Number(best.token);
      const failureCount = Number(failure.token);
      if (!Number.isFinite(failureCount)) return best;
      if (!Number.isFinite(bestCount) || failureCount < bestCount) return failure;
      return best;
    });
  }
  return matching[0];
}

function missingMessage(point: CatchUpPoint, points: CatchUpPoint[], budget: number): string {
  const cap = catchUpCapFor(point, points, budget);
  return 'missing: ' + point.id + ' has no rewritten line, cap is ' + cap;
}

function chooseReply(best: Map<string, AcceptedLine>): CatchUpReply | undefined {
  const counts = new Map<CatchUpReply, { count: number; words: number; order: number }>();
  for (const accepted of best.values()) {
    const entry = counts.get(accepted.reply) ?? { count: 0, words: 0, order: accepted.order };
    entry.count += 1;
    entry.words += accepted.words;
    entry.order = Math.max(entry.order, accepted.order);
    counts.set(accepted.reply, entry);
  }
  let chosen: CatchUpReply | undefined;
  let chosenStats: { count: number; words: number; order: number } | undefined;
  for (const [reply, stats] of counts) {
    if (
      !chosenStats ||
      stats.count > chosenStats.count ||
      (stats.count === chosenStats.count && stats.words > chosenStats.words) ||
      (stats.count === chosenStats.count && stats.words === chosenStats.words && stats.order > chosenStats.order)
    ) {
      chosen = reply;
      chosenStats = stats;
    }
  }
  return chosen;
}

async function runFirstSet(
  input: { points: CatchUpPoint[]; budget: number },
  ledger: Ledger,
  fn: CatchUpFn,
  log: (line: string) => void,
): Promise<FirstSetResult> {
  const settled = await Promise.allSettled([0, 1, 2].map(() => fn(input)));
  const best = new Map<string, AcceptedLine>();
  const failuresByPoint = new Map<string, CatchUpFailure[]>();
  const replies: CatchUpReply[] = [];
  for (const item of settled) {
    if (item.status !== 'fulfilled') continue;
    const reply = item.value;
    logCatchUpReply(reply, log);
    const order = replies.length;
    replies.push(reply);
    const evaluation = evaluateCatchUpCandidate(reply.candidate, ledger, input.points, input.budget);
    logCatchUpFailures(evaluation.failures, log);
    for (const failure of evaluation.failures) {
      if (!failure.pointId) continue;
      const list = failuresByPoint.get(failure.pointId) ?? [];
      list.push(failure);
      failuresByPoint.set(failure.pointId, list);
    }
    for (const line of evaluation.passing) {
      const words = countWords(line.text);
      const current = best.get(line.id);
      if (!current || words >= current.words) {
        best.set(line.id, { line, words, reply, order });
      }
    }
  }
  let failedPoints = input.points.filter((point) => !best.has(point.id) && failuresByPoint.has(point.id));
  let messages = failedPoints.map((point) => {
    const failure = failureForPoint(point, failuresByPoint.get(point.id) ?? []);
    return failure?.message ?? missingMessage(point, input.points, input.budget);
  });
  if (best.size === 0 && failedPoints.length === 0) {
    failedPoints = [...input.points];
    messages = input.points.map((point) => missingMessage(point, input.points, input.budget));
  }
  return { best, failedPoints, messages, replies };
}

function candidateFrom(best: Map<string, AcceptedLine>, points: CatchUpPoint[]): CatchUpCandidate {
  return {
    lines: points
      .map((point) => best.get(point.id))
      .filter((accepted): accepted is AcceptedLine => accepted !== undefined)
      .map((accepted) => ({ id: accepted.line.id, text: accepted.line.text })),
    drops: [],
  };
}

export async function runCatchUpSet(
  input: { points: CatchUpPoint[]; budget: number },
  ledger: Ledger,
  fn: CatchUpFn,
  log: (line: string) => void,
): Promise<{ ok: true; candidate: CatchUpCandidate; reply: CatchUpReply | undefined } | { ok: false; reason: string; failures: string[] }> {
  const first = await runFirstSet(input, ledger, fn, log);
  if (first.best.size > 0) {
    return { ok: true, candidate: candidateFrom(first.best, input.points), reply: chooseReply(first.best) };
  }
  const messages = [...new Set(first.messages)];
  return { ok: false, reason: messages.length ? messages.join('; ') : 'error', failures: messages };
}

export type CatchUpRunOutcome =
  | { ok: true; candidate: CatchUpCandidate; reply: CatchUpReply | undefined; repaired: boolean; timedOut?: false }
  | { ok: false; reason: string; repaired: boolean; failures: string[]; timedOut?: boolean };

export const CATCH_UP_TIMEOUT_MS = 4000;

export async function runCatchUpWithRepair(
  input: { points: CatchUpPoint[]; budget: number },
  ledger: Ledger,
  fn: CatchUpFn,
  log: (line: string) => void,
): Promise<CatchUpRunOutcome> {
  const first = await runFirstSet(input, ledger, fn, log);
  const best = new Map(first.best);
  let repaired = false;
  let lastFailures = first.messages;
  if (first.failedPoints.length > 0) {
    let repairReply: CatchUpReply | undefined;
    try {
      repairReply = await fn({
        points: first.failedPoints,
        budget: input.budget,
        failures: first.messages,
      });
    } catch (error) {
      if (best.size === 0) throw error;
      return {
        ok: true,
        candidate: candidateFrom(best, input.points),
        reply: chooseReply(best),
        repaired: false,
      };
    }
    logCatchUpReply(repairReply, log);
    const evaluation = evaluateCatchUpCandidate(repairReply.candidate, ledger, first.failedPoints, input.budget);
    logCatchUpFailures(evaluation.failures, log);
    const order = first.replies.length;
    for (const line of evaluation.passing) {
      if (best.has(line.id)) continue;
      best.set(line.id, { line, words: countWords(line.text), reply: repairReply, order });
      repaired = true;
    }
    const failedAfterRepair = first.failedPoints.filter((point) => !best.has(point.id));
    if (failedAfterRepair.length > 0) {
      const repairMessages = failedAfterRepair.map((point) => {
        const failure = failureForPoint(point, evaluation.failures);
        return failure?.message ?? missingMessage(point, first.failedPoints, input.budget);
      });
      lastFailures = repairMessages;
    }
  }
  if (best.size > 0) {
    return {
      ok: true,
      candidate: candidateFrom(best, input.points),
      reply: chooseReply(best),
      repaired,
    };
  }
  const messages = [...new Set(lastFailures)];
  return { ok: false, repaired, reason: messages.length ? messages.join('; ') : 'error', failures: messages };
}

export async function runCatchUpWithTimeout(
  input: { points: CatchUpPoint[]; budget: number },
  ledger: Ledger,
  fn: CatchUpFn,
  log: (line: string) => void,
  timeoutMs: number,
): Promise<CatchUpRunOutcome> {
  let timedOut = false;
  const safeLog = (line: string): void => {
    if (!timedOut) log(line);
  };
  const guardedFn: CatchUpFn = (request) => {
    if (timedOut) return new Promise<CatchUpReply>(() => {});
    return fn(request);
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<CatchUpRunOutcome>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      resolve({ ok: false, reason: 'timeout', repaired: false, failures: [], timedOut: true });
    }, timeoutMs);
  });
  const work = runCatchUpWithRepair(input, ledger, guardedFn, safeLog);
  const result = await Promise.race([work, timeout]);
  if (timer !== undefined) clearTimeout(timer);
  return result;
}
