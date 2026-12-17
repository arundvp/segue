import type { Ledger } from './ledger.ts';
import { requestBridge, type BridgeOutcome } from './planner.ts';
import { checkBridge } from './verifier.ts';

export interface BridgeResult {
  bridgeText: string;
  model: string;
  rewriteMs: number;
  error: string;
  shown: boolean;
  nextPointId: string;
}

export async function runBridge(input: {
  ledger: Ledger;
  order: string[];
  finalSpoken: string[];
  bridgeFn?: (input: { ledger: Ledger; spoken: string[]; nextText: string }) => Promise<BridgeOutcome>;
  nowMs: () => number;
}): Promise<BridgeResult | null> {
  const pendingIds = input.ledger.points.filter((point) => point.status === 'pending').map((point) => point.id);
  const nextId = input.order.find((id) => pendingIds.includes(id)) ?? pendingIds[0];
  const next = input.ledger.points.find((point) => point.id === nextId);
  if (!next || next.text.trim().split(/\s+/).filter(Boolean).length < 5) return null;
  const started = input.nowMs();
  const spoken = input.finalSpoken.length > 0 ? input.finalSpoken : input.ledger.spoken;
  try {
    const outcome = await (input.bridgeFn ?? requestBridge)({
      ledger: input.ledger,
      spoken,
      nextText: next.text,
    });
    const rewriteMs = Math.round(input.nowMs() - started);
    const text = outcome.text.trim();
    if (outcome.ok) {
      const verdict = checkBridge(text, input.ledger, spoken, next.text);
      if (verdict === 'pass') {
        return { bridgeText: text, model: outcome.model, rewriteMs, error: '', shown: true, nextPointId: next.id };
      }
      return { bridgeText: '', model: outcome.model, rewriteMs, error: verdict, shown: false, nextPointId: next.id };
    }
    const failure = outcome.failure && outcome.failure !== 'bridge' ? outcome.failure : 'it did not pass the check';
    return { bridgeText: '', model: outcome.model, rewriteMs, error: failure, shown: false, nextPointId: next.id };
  } catch (error) {
    return { bridgeText: '', model: '', rewriteMs: 0, error: error instanceof Error ? error.message : String(error), shown: false, nextPointId: next.id };
  }
}
