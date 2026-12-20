import { countWords, markCredited, markDropped, markFinished, setFrozenLines, type Ledger } from './ledger.ts';
import type { Coverage } from './coverage.ts';
import { LAST_WORDS_NEEDED, LAST_WORDS_WINDOW } from './coverage.ts';
import { frozenTexts } from './view.ts';

export interface CompletionInput {
  ledger: Ledger;
  coverage: Coverage;
  order: string[];
  frozen: string[];
  confirmedTargetId?: string;
  silenceSec?: number;
  offScript?: boolean;
  pendingWords?: string[];
  wordsHeardSinceCurrent?: number;
}

export interface CompletionResult {
  ledger: Ledger;
  order: string[];
  frozen: string[];
  events: string[];
}

const EARLY_WORDS_LOW_PACE = 3;
const EARLY_WORDS_MID_PACE = 4;
const EARLY_WORDS_HIGH_PACE = 5;
const LOW_PACE_BOUNDARY = 110;
const HIGH_PACE_BOUNDARY = 170;
const END_SILENCE_SEC = 5;
const END_WORDS_NUMERATOR = 9;
const END_WORDS_DENOMINATOR = 10;

function lastWindowForPace(paceWpm: number): number {
  if (paceWpm < LOW_PACE_BOUNDARY) return EARLY_WORDS_LOW_PACE;
  if (paceWpm < HIGH_PACE_BOUNDARY) return EARLY_WORDS_MID_PACE;
  return EARLY_WORDS_HIGH_PACE;
}

function atLeastHalfCovered(coverage: Coverage, pointId: string): boolean {
  const total = coverage.wordCount(pointId);
  return total > 0 && coverage.coveredCount(pointId) * 2 >= total;
}

export function completeSession(input: CompletionInput): CompletionResult {
  let ledger = input.ledger;
  let order = input.order;
  let frozen = input.frozen;
  const events: string[] = [];
  const onScript = !input.offScript;
  const pendingWords = input.pendingWords ?? [];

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
    const halfCovered = atLeastHalfCovered(input.coverage, point.id);
    let coverageWithPending = input.coverage;
    if (onScript && halfCovered && pendingWords.length > 0) {
      coverageWithPending = input.coverage.clone();
      for (const word of pendingWords) coverageWithPending.observe(point.id, word);
    }

    const lastWords = input.coverage.lastWordsHeard(point.id, LAST_WORDS_WINDOW, LAST_WORDS_NEEDED);
    const lastWordsWithPending = !lastWords && onScript && halfCovered &&
      coverageWithPending.lastWordsHeard(point.id, LAST_WORDS_WINDOW, LAST_WORDS_NEEDED);

    const earlyWindow = lastWindowForPace(ledger.paceWpm);
    const earlyHeard = input.coverage.lastWordsHeard(point.id, earlyWindow, LAST_WORDS_NEEDED);
    const earlyWithPending = !earlyHeard && onScript && halfCovered &&
      coverageWithPending.lastWordsHeard(point.id, earlyWindow, LAST_WORDS_NEEDED);
    const creditedWithPending = point.credited ||
      (onScript && halfCovered && coverageWithPending.isCredited(point.id));
    const earlyBase = nextId !== undefined && onScript && point.credited && earlyHeard;
    const earlyHypo = nextId !== undefined && onScript && creditedWithPending &&
      (earlyHeard || earlyWithPending);

    const lastPendingLine = sequence.length === 1 && sequence[0] === point.id;
    const pointWords = countWords(point.text);
    const heardEnoughForEnd = pointWords > 0 &&
      (input.wordsHeardSinceCurrent ?? 0) * END_WORDS_DENOMINATOR >= pointWords * END_WORDS_NUMERATOR;
    const endOfTalk = lastPendingLine && halfCovered && heardEnoughForEnd &&
      (input.silenceSec ?? 0) >= END_SILENCE_SEC;

    const nextPointConfirmed = !input.offScript &&
      input.confirmedTargetId !== undefined &&
      nextId === input.confirmedTargetId;
    const silentAndCredited = !input.offScript && point.credited && (input.silenceSec ?? 0) >= 1.5;
    const finishWithoutPending = lastWords || earlyBase || nextPointConfirmed || silentAndCredited || endOfTalk;
    const finishWithPending = !finishWithoutPending && (lastWordsWithPending || earlyHypo);
    if (finishWithoutPending || finishWithPending) {
      if (finishWithPending) {
        for (const word of pendingWords) input.coverage.observe(point.id, word);
        if (!point.credited && input.coverage.isCredited(point.id)) {
          ledger = markCredited(ledger, point.id);
          events.push('point said ' + point.id + ': ' + point.text);
        }
      }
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
