import type { Ledger } from './ledger.ts';
import { tokensPerSecond, type CatchUpReply } from './planner.ts';
import { selectCatchUp, type CatchUpCandidate, type CatchUpFailure, type CatchUpPoint } from './verifier.ts';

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
  | { ok: true; candidate: CatchUpCandidate; reply: CatchUpReply | undefined; repaired: boolean; timedOut?: false }
  | { ok: false; reason: string; repaired: boolean; failures: string[]; timedOut?: boolean };

export const CATCH_UP_TIMEOUT_MS = 4000;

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
