import { countWords, pendingPoints, wordBudget, type Ledger } from './ledger.ts';
import type { Schedule } from './verifier.ts';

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
