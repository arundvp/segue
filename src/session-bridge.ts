import type { Ledger } from './ledger.ts';
import { requestBridge, type BridgeOutcome } from './planner.ts';
import { repeatsPoint } from './view.ts';

export interface BridgeResult {
  bridgeText: string;
  model: string;
  rewriteMs: number;
  error: string;
  shown: boolean;
}

export async function runBridge(input: {
  ledger: Ledger;
  order: string[];
  finalSpoken: string[];
  bridgeFn?: (input: { ledger: Ledger; spoken: string[]; nextText: string }) => Promise<BridgeOutcome>;
  nowMs: () => number;
}): Promise<BridgeResult | null> {
  const next = input.ledger.points.find((point) => point.id === input.order[0]);
  if (!next || next.text.trim().split(/\s+/).filter(Boolean).length < 5) return null;
  const started = input.nowMs();
  try {
    const outcome = await (input.bridgeFn ?? requestBridge)({
      ledger: input.ledger,
      spoken: input.finalSpoken.length > 0 ? input.finalSpoken : input.ledger.spoken,
      nextText: next.text,
    });
    const rewriteMs = Math.round(input.nowMs() - started);
    const text = outcome.text.trim();
    if (outcome.ok && !repeatsPoint(text, next.text)) {
      return { bridgeText: text, model: outcome.model, rewriteMs, error: '', shown: true };
    }
    if (outcome.ok) {
      return { bridgeText: '', model: outcome.model, rewriteMs, error: 'bridge rejected: repeats the next point', shown: false };
    }
    return { bridgeText: '', model: outcome.model, rewriteMs, error: 'bridge rejected: ' + (outcome.failure ?? 'check'), shown: false };
  } catch (error) {
    return { bridgeText: '', model: '', rewriteMs: 0, error: error instanceof Error ? error.message : String(error), shown: false };
  }
}