import { countWords, type Ledger, type PointInput } from '../src/ledger.ts';
import { Session } from '../src/session.ts';
import { tokensPerSecond, type BridgeOutcome, type CatchUpReply } from '../src/planner.ts';
import {
  catchUpMode, catchUpWords, checkStructure, hasNegation, minimumLineFloor, minimumLineLimit, namesAllowed, numbersMatch, overlapEnough, sentenceAllowed,
  type CatchUpPoint,
} from '../src/verifier.ts';

export const CATCH_UP_CHECKS = ['structure', 'budget', 'line-length', 'numbers', 'names', 'negation', 'coverage', 'sentence'] as const;
export type CatchUpCheckLabel = (typeof CATCH_UP_CHECKS)[number];

export interface CatchUpFixture {
  id: string;
  targetSec: number;
  points: PointInput[];
  variants: Record<string, { transcript: string; wpmFactor?: number }>;
}

export interface CatchUpCandidateRow {
  checks: Record<CatchUpCheckLabel, boolean>;
  model: string;
  tokens_per_second: number;
}

export interface CatchUpBenchRow {
  scenario: string;
  variant: string;
  applied: boolean;
  reason: string;
  ms_to_verified: number;
  model: string;
  tokens_per_second: number;
  candidates: CatchUpCandidateRow[];
}

export interface CatchUpSummary {
  scenarios: number;
  applied: number;
  check_rates: Record<CatchUpCheckLabel, number>;
  median_ms: number;
  slowest_ms: number;
}

export interface CatchUpScenarioDeps {
  now?: () => number;
  variant?: string;
  catchUpFn?: (input: { points: CatchUpPoint[]; budget: number; failures?: string[] }) => Promise<CatchUpReply>;
}

export function stubCatchUpReply(input: { points: CatchUpPoint[]; budget: number }): CatchUpReply {
  const must = input.points.filter((point) => point.must);
  const optional = input.points.filter((point) => !point.must);
  const lines = must.map((point) => ({ id: point.id, text: point.text }));
  let total = must.reduce((sum, point) => sum + point.words, 0);
  for (const point of optional) {
    if (total + point.words <= input.budget) {
      lines.push({ id: point.id, text: point.text });
      total += point.words;
    }
  }
  const kept = new Set(lines.map((line) => line.id));
  const drops = input.points.filter((point) => !kept.has(point.id)).map((point) => point.id);
  return { candidate: { lines, drops }, model: 'stub', ttftMs: 0, totalMs: 0, outputTokens: 0 };
}

export function checkCatchUpCandidate(
  candidate: CatchUpReply['candidate'],
  ledger: Ledger,
  points: CatchUpPoint[],
  budget: number,
): Record<CatchUpCheckLabel, boolean> {
  const byId = new Map(points.map((point) => [point.id, point]));
  const lines = candidate.lines.filter((line) => byId.has(line.id));
  const known = lines.length === candidate.lines.length;
  const total = catchUpWords(candidate);
  const original = (id: string): string => byId.get(id)!.text;
  const minimum = catchUpMode(budget) === 'minimum';
  return {
    structure: checkStructure(candidate, ledger, points) === 'pass',
    budget: minimum
      ? lines.every((line) => {
          const text = original(line.id);
          const words = countWords(line.text);
          return words >= minimumLineFloor(text) && words <= minimumLineLimit(text);
        })
      : total <= budget && total >= budget * 0.6,
    'line-length': known && lines.every((line) => countWords(line.text) <= countWords(original(line.id)) && countWords(line.text) <= 22),
    numbers: known && lines.every((line) => numbersMatch(original(line.id), line.text)),
    names: known && lines.every((line) => namesAllowed(original(line.id), line.text)),
    negation: known && lines.every((line) => !hasNegation(original(line.id)) || hasNegation(line.text)),
    coverage: known && lines.every((line) => overlapEnough(original(line.id), line.text)),
    sentence: known && lines.every((line) => sentenceAllowed(original(line.id), line)),
  };
}

export async function runCatchUpScenario(
  fixture: CatchUpFixture,
  deps: CatchUpScenarioDeps = {},
): Promise<CatchUpBenchRow> {
  const variantName = deps.variant ?? 'slow';
  const variant = fixture.variants[variantName];
  if (!variant) throw new Error('unknown variant ' + variantName);
  const wpm = 150 * (variant.wpmFactor ?? 1);
  const baseFn = deps.catchUpFn ?? (async (input) => stubCatchUpReply(input));
  const captured: Array<{ input: { points: CatchUpPoint[]; budget: number }; ledger: Ledger; reply: CatchUpReply }> = [];
  let session: Session;
  const wrapped = async (input: { points: CatchUpPoint[]; budget: number }): Promise<CatchUpReply> => {
    const reply = await baseFn(input);
    captured.push({ input, ledger: session.state.ledger, reply });
    return reply;
  };
  const bridge: BridgeOutcome = { text: 'So the detour brings us back to the next point.', model: 'stub', ttftMs: 0, totalMs: 0, ok: true };
  session = new Session(fixture.points, fixture.targetSec, {
    now: deps.now, offScriptDelayMs: 0, cooldownMs: 0, log: () => {},
    bridgeFn: async () => bridge, catchUpFn: wrapped,
  });
  let caught = 0;
  for (const word of variant.transcript.split(/\s+/).filter(Boolean)) {
    session.hear([word]);
    session.tick(60 / wpm);
    if (session.catchUpCount > caught) {
      caught = session.catchUpCount;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    if (session.state.caughtUpMs !== null || session.state.keptReason) break;
  }
  const state = session.state;
  const applied = state.caughtUpMs !== null;
  const candidates = captured.map(({ input, ledger, reply }) => ({
    checks: checkCatchUpCandidate(reply.candidate, ledger, input.points, input.budget),
    model: reply.model,
    tokens_per_second: tokensPerSecond(reply.outputTokens, reply.totalMs),
  }));
  const planned = new Map(state.planned.map((line) => [line.id, line.text]));
  const selected = captured.find(({ reply }) => reply.candidate.lines.length > 0 && reply.candidate.lines.every((line) => planned.get(line.id) === line.text));
  return {
    scenario: fixture.id, variant: variantName, applied,
    reason: state.keptReason, ms_to_verified: state.caughtUpMs ?? -1,
    model: state.model,
    tokens_per_second: selected ? tokensPerSecond(selected.reply.outputTokens, selected.reply.totalMs) : 0,
    candidates,
  };
}

export function summarizeCatchUp(rows: CatchUpBenchRow[]): CatchUpSummary {
  const all = rows.flatMap((row) => row.candidates);
  const check_rates = {} as Record<CatchUpCheckLabel, number>;
  for (const check of CATCH_UP_CHECKS) {
    check_rates[check] = all.length === 0 ? 0 : all.filter((candidate) => candidate.checks[check]).length / all.length;
  }
  const times = rows.filter((row) => row.applied && row.ms_to_verified >= 0).map((row) => row.ms_to_verified).sort((a, b) => a - b);
  const median_ms = times.length === 0 ? 0
    : times.length % 2 === 1 ? times[Math.floor(times.length / 2)]
      : Math.round((times[times.length / 2 - 1] + times[times.length / 2]) / 2);
  const slowest_ms = times.length === 0 ? 0 : times[times.length - 1];
  return {
    scenarios: rows.length,
    applied: rows.filter((row) => row.applied).length,
    check_rates, median_ms, slowest_ms,
  };
}