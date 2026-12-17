import { markDropped, markSaid, setFrozenLines, type Ledger } from './ledger.ts';
import type { Coverage } from './coverage.ts';
import { frozenTexts, nextOrder } from './view.ts';

export interface CompletionInput {
  ledger: Ledger;
  coverage: Coverage;
  alignMatched: number[];
  order: string[];
  frozen: string[];
}

export interface CompletionResult {
  ledger: Ledger;
  order: string[];
  frozen: string[];
  events: string[];
}

export function completeSession(input: CompletionInput): CompletionResult {
  let ledger = input.ledger;
  let order = input.order;
  let frozen = input.frozen;
  const events: string[] = [];
  const { said } = input.coverage.completion(ledger, input.alignMatched);
  for (const id of said) {
    ledger = markSaid(ledger, id);
    const point = ledger.points.find((candidate) => candidate.id === id);
    events.push('point said ' + id + (point ? ': ' + point.text : ''));
  }
  if (said.length > 0) {
    const indices = said
      .map((id) => ledger.points.findIndex((point) => point.id === id))
      .filter((index) => index >= 0);
    const furthest = Math.max(...indices, -1);
    for (let index = 0; index < furthest; index += 1) {
      const point = ledger.points[index];
      if (point.status === 'pending' && !point.must) {
        ledger = markDropped(ledger, point.id, 'skip');
      }
    }
  }
  if (said.length > 0 && order.length > 0) {
    order = nextOrder(order, ledger);
    frozen = frozenTexts(order, ledger);
    ledger = setFrozenLines(ledger, frozen);
  }
  return { ledger, order, frozen, events };
}
