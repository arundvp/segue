import { markCredited, markDropped, markFinished, setFrozenLines, type Ledger } from './ledger.ts';
import type { Coverage } from './coverage.ts';
import { frozenTexts } from './view.ts';

export interface CompletionInput {
  ledger: Ledger;
  coverage: Coverage;
  order: string[];
  frozen: string[];
  confirmedTargetId?: string;
  silenceSec?: number;
  offScript?: boolean;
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

  for (const point of ledger.points) {
    if (point.credited) continue;
    if (!input.coverage.isCredited(point.id)) continue;
    ledger = markCredited(ledger, point.id);
    events.push('point said ' + point.id + ': ' + point.text);
  }
  const pendingBefore = ledger.points.filter((point) => point.status === 'pending');
  const baseOrder = order.length ? order : pendingBefore.map((point) => point.id);
  const sequence = baseOrder.filter((id) =>
    ledger.points.some((point) => point.id === id && point.status === 'pending'),
  );

  let finishedAny = false;
  for (const point of ledger.points) {
    if (point.status !== 'pending' || point.finished) continue;
    const index = sequence.indexOf(point.id);
    const nextId = index >= 0
      ? sequence.slice(index + 1).find((id) => {
          const candidate = ledger.points.find((entry) => entry.id === id);
          return candidate?.status === 'pending';
        })
      : undefined;
    const lastWords = input.coverage.lastThreeHeard(point.id);
    const nextPointConfirmed = !input.offScript &&
      input.confirmedTargetId !== undefined &&
      nextId === input.confirmedTargetId;
    const silentAndCredited = !input.offScript && point.credited && (input.silenceSec ?? 0) >= 1.5;
    if (lastWords || nextPointConfirmed || silentAndCredited) {
      ledger = markFinished(ledger, point.id);
      finishedAny = true;
    }
  }

  let droppedAny = false;
  if (finishedAny) {
    const furthest = Math.max(
      ...ledger.points
        .map((point, index) => (point.finished ? index : -1))
        .filter((index) => index >= 0),
      -1,
    );
    for (let index = 0; index < furthest; index += 1) {
      const point = ledger.points[index];
      if (point.status === 'pending' && !point.must) {
        ledger = markDropped(ledger, point.id, 'skip');
        droppedAny = true;
      }
    }
  }

  if ((finishedAny || droppedAny) && order.length > 0) {
    order = order.filter((id) =>
      ledger.points.some((point) => point.id === id && point.status === 'pending'),
    );
    frozen = frozenTexts(order, ledger);
    ledger = setFrozenLines(ledger, frozen);
  }

  return { ledger, order, frozen, events };
}
