import {
  countWords, createLedger, markDropped, markSpoken, pendingPoints, restorePoint, setFrozenLines, setPace,
  type Ledger, type PointInput,
} from './ledger.ts';
import { buildScript, initialAlignState, isCommon, reanchorAlign, type AlignState, type ScriptWord } from './aligner.ts';
import { schedule, type BridgeOutcome } from './planner.ts';
import type { Schedule } from './verifier.ts';
import { Coverage } from './coverage.ts';
import { catchUpScope, matchingPoints, pendingOrderIds, type CatchUpFn } from './catchup.ts';
import { PaceTracker } from './pace.ts';
import { runMustSayGuard } from './must-say-guard.ts';
import { frozenTexts, sessionStateFor, type SessionState } from './view.ts';
import { completeSession } from './session-completion.ts';
import { projectedFinishSec, projectionFor } from './projection.ts';

export interface SessionDeps {
  now?: () => number;
  offScriptDelayMs?: number;
  bridgeDelayMs?: number;
  bridgeCooldownMs?: number;
  cooldownMs?: number;
  log?: (line: string) => void;
  paceMeasured?: boolean;
  catchUpTimeoutMs?: number;
  bridgeFn?: (input: { ledger: Ledger; spoken: string[]; nextText: string }) => Promise<BridgeOutcome>;
  catchUpFn?: CatchUpFn;
}

const SENTENCE_CAP = 25;
const MIN_PACE = 60;
const MAX_PACE = 300;
const CATCH_UP_COOLDOWN_MS = 15000;
const CATCH_UP_MIN_GAP_MS = 5000;
const CATCH_UP_OVER_BUDGET = 0.1;
const PACE_BUDGET_DROP = 0.15;
const RESTORE_COOLDOWN_MS = 10000;

export class SessionBase {
  protected ledger: Ledger;
  protected baseline: Ledger;
  protected align: AlignState = initialAlignState();
  protected script: ScriptWord[];
  protected coverage: Coverage;
  protected buffer: string[] = [];
  protected transcript: string[] = [];
  protected finalSpoken: string[] = [];
  protected offScriptFinalized: string[] = [];
  protected offScriptWords: string[] = [];
  protected missWords: string[] = [];
  protected offScriptWordTotal = 0;
  protected lastFinalized: { parts: string[]; elapsedSec: number; now: number } | null = null;
  protected order: string[] = [];
  protected frozen: string[] = [];
  protected missedIds: string[] = [];
  protected originals = new Map<string, string>();
  protected shortened = new Set<string>();
  protected bridgeText = '';
  protected bridgeWords: string[] = [];
  protected bridgeReadIndex = 0;
  protected model = '';
  protected rewriteMs = 0;
  protected rewriting = false;
  protected error = '';
  protected keptReason = '';
  protected caughtUpMs: number | null = null;
  protected spokenWords = 0;
  protected offSince: number | null = null;
  protected offSinceElapsedSec = 0;
  protected replannedOff = false;
  protected lastRewriteAt = Number.NEGATIVE_INFINITY;
  protected lastBridgeAt = Number.NEGATIVE_INFINITY;
  protected lastBridgeElapsedSec = Number.NEGATIVE_INFINITY;
  protected bridgeTargetId: string | undefined;
  protected bridgeMatchedBase = 0;
  protected bridgeBusy = false;
  protected bridgeToken = 0;
  protected bridgeEndLogged = false;
  protected lastCatchUpAt = Number.NEGATIVE_INFINITY;
  protected lastCatchUpBudget: number | null = null;
  protected paceMeasured = false;
  protected paceTracker = new PaceTracker();
  protected catchUps = 0;
  protected catchUpBusy = false;
  protected guardDropped = false;
  protected events: string[] = [];
  protected restoredAt = new Map<string, number>();
  protected lastHeardSec: number | null = null;
  protected confirmedTarget: string | undefined;
  protected preview: string[] = [];
  protected trackedCurrentId: string | undefined;
  protected currentLineStartWord = 0;
  protected deps: SessionDeps;

  constructor(points: PointInput[], targetSec: number, deps: SessionDeps = {}) {
    this.deps = deps;
    this.paceMeasured = deps.paceMeasured ?? false;
    this.ledger = createLedger(points, targetSec);
    this.baseline = this.ledger;
    this.script = buildScript(this.ledger.points);
    this.coverage = new Coverage(this.script);
  }

  get state(): SessionState {
    return sessionStateFor({
      ledger: this.ledger, order: this.order, frozen: this.frozen, missedIds: this.missedIds,
      shortened: this.shortened, bridge: this.bridgeText, buffer: this.buffer,
      transcript: this.transcript, events: this.events, originals: this.originals, model: this.model, rewriteMs: this.rewriteMs,
      rewriting: this.rewriting, error: this.error, keptReason: this.keptReason, caughtUpMs: this.caughtUpMs,
      lastHeardSec: this.lastHeardSec,
    });
  }

  get catchUpCount(): number {
    return this.catchUps;
  }

  catchUpDue(): boolean {
    if (this.ledger.state !== 'ON_SCRIPT' || !this.paceMeasured) return false;
    const scope = catchUpScope(this.ledger, this.order, this.originals, this.nextPointStarted());
    const candidateWords = scope.points.reduce((total, point) => total + countWords(point.text), 0);
    const overBudget = candidateWords > scope.budget * (1 + CATCH_UP_OVER_BUDGET);
    const guardNeedsCatchUp = this.guardDropped &&
      this.projectionBehind(scope.frozenIds[0]) &&
      scope.points.some((point) => point.must && point.status === 'pending' && !this.shortened.has(point.id));
    if (!overBudget && !guardNeedsCatchUp) return false;
    const since = this.nowMs() - this.lastCatchUpAt;
    if (since < CATCH_UP_MIN_GAP_MS) return false;
    const paceShrank = this.lastCatchUpBudget !== null && this.lastCatchUpBudget > 0 &&
      scope.budget < this.lastCatchUpBudget * (1 - PACE_BUDGET_DROP);
    return paceShrank || since >= CATCH_UP_COOLDOWN_MS;
  }

  stop(): void {}

  protected markCompleted(): void {
    const silenceSec = this.lastHeardSec === null ? 0 : this.ledger.elapsedSec - this.lastHeardSec;
    const result = completeSession({
      ledger: this.ledger,
      coverage: this.coverage,
      order: this.order,
      frozen: this.frozen,
      confirmedTargetId: this.confirmedTarget,
      silenceSec,
      offScript: this.ledger.state === 'OFF_SCRIPT',
      pendingWords: this.preview,
      wordsHeardSinceCurrent: this.wordsHeardSinceCurrent(),
    });
    this.confirmedTarget = undefined;
    this.ledger = result.ledger;
    this.order = result.order;
    this.frozen = result.frozen;
    this.reconcilePlan();
    for (const event of result.events) {
      this.addEvent(event);
    }
    if (pendingPoints(this.ledger).length === 0) {
      this.clearBridgeCard();
    }
    this.missedIds = this.missedIds.filter((id) =>
      this.ledger.points.some((point) => point.id === id && point.must && !point.credited),
    );
    this.syncCurrentLineTracking();
  }

  protected firstPendingId(): string | undefined {
    const pending = pendingPoints(this.ledger);
    if (pending.length === 0) return undefined;
    if (this.order.length > 0) {
      const ordered = this.order.find((id) => pending.some((point) => point.id === id));
      if (ordered) return ordered;
    }
    return pending[0]?.id;
  }

  protected wordsHeardSinceCurrent(): number {
    return Math.max(0, this.spokenWords - this.currentLineStartWord);
  }

  protected syncCurrentLineTracking(): void {
    const current = this.firstPendingId();
    if (current !== this.trackedCurrentId) {
      this.trackedCurrentId = current;
      this.currentLineStartWord = this.spokenWords;
      this.preview = [];
    }
  }

  protected recordSkipped(ids: string[]): void {
    for (const id of ids) {
      const point = this.ledger.points.find((candidate) => candidate.id === id);
      if (point?.must && point.status === 'pending' && !point.credited && !this.missedIds.includes(id)) {
        this.missedIds = [...this.missedIds, id];
      }
    }
  }

  protected trackerPointId(): string | undefined {
    return this.script[this.align.position]?.pointId ?? this.script[this.align.position - 1]?.pointId;
  }

  protected nextPendingPointId(): string | undefined {
    const pending = new Set(pendingPoints(this.ledger).map((point) => point.id));
    const ordered = this.order.find((id) => pending.has(id));
    if (ordered) return ordered;
    return pendingPoints(this.ledger)[0]?.id;
  }

  protected nextPointStarted(): boolean {
    const nextId = pendingOrderIds(this.ledger, this.order)[1];
    return nextId === undefined ? true : this.pointStarted(nextId);
  }

  protected projectionBehind(activeId?: string): boolean {
    const projection = projectionFor(this.ledger, activeId);
    return projectedFinishSec(this.ledger, projection.totalWords) > this.ledger.targetSec;
  }

  protected matchedWordsInPoint(id: string): number {
    return this.align.matched.filter((index) => this.script[index]?.pointId === id).length;
  }

  protected remainingWordsInPoint(id: string): number {
    const point = this.ledger.points.find((candidate) => candidate.id === id);
    if (!point || point.credited) return 0;
    const total = countWords(point.text);
    return Math.max(0, total - this.coverage.coveredCount(id));
  }

  protected clearBridgeCard(): void {
    this.bridgeText = '';
    this.bridgeWords = [];
    this.bridgeReadIndex = 0;
    this.bridgeTargetId = undefined;
    this.bridgeMatchedBase = 0;
  }

  protected confirmedTargetFromAlignment(positionBefore: number): string | undefined {
    if (this.align.position <= positionBefore) return undefined;
    const last = this.align.position - 1;
    const previous = last - 1;
    if (previous < 0) return undefined;
    const first = this.script[previous];
    const second = this.script[last];
    if (!first || !second || first.pointId !== second.pointId) return undefined;
    if (isCommon(first.word) || isCommon(second.word)) return undefined;
    return first.pointId;
  }

  protected measure(): void {
    const pace = this.paceTracker.measure(this.ledger.elapsedSec);
    if (pace === null) return;
    this.ledger = setPace(this.ledger, Math.min(MAX_PACE, Math.max(MIN_PACE, pace)));
    this.paceMeasured = true;
  }

  protected pointStarted(id: string): boolean {
    if (this.coverage.started(id)) return true;
    if (this.align.recent.some((index) => index !== null && this.script[index]?.pointId === id)) return true;
    const first = this.script.findIndex((word) => word.pointId === id);
    return first >= 0 && this.align.position > first;
  }

  protected isRestoreProtected(id: string): boolean {
    const restoredAt = this.restoredAt.get(id);
    return restoredAt !== undefined && this.nowMs() - restoredAt < RESTORE_COOLDOWN_MS;
  }

  protected schedulePlan(): Schedule {
    const keepIds = new Set<string>();
    for (const [id] of this.restoredAt) {
      if (this.isRestoreProtected(id)) keepIds.add(id);
    }
    const pending = pendingPoints(this.ledger);
    const pendingIds = new Set(pending.map((point) => point.id));
    const nowId = this.order.find((id) => pendingIds.has(id)) ?? pending[0]?.id;
    if (nowId) keepIds.add(nowId);
    return schedule(this.ledger, keepIds);
  }

  protected restoreDroppedPoints(): void {
    if (this.catchUpBusy) return;
    const oldScript = this.script;
    const oldAlign = this.align;
    const activeId = this.order[0] ?? pendingPoints(this.ledger)[0]?.id;
    const projection = projectionFor(this.ledger, activeId);
    if (projection.restoreIds.length === 0) return;
    let next = this.ledger;
    for (const id of projection.restoreIds) {
      next = restorePoint(next, id);
    }
    const baseOrder = this.order.length
      ? [...this.order]
      : pendingPoints(next).map((point) => point.id).filter((id) => !projection.restoreIds.includes(id));
    const order = [...baseOrder];
    for (const id of projection.restoreIds) {
      const pointIndex = next.points.findIndex((point) => point.id === id);
      const insertAt = order.findIndex((existing) => {
        const existingIndex = next.points.findIndex((point) => point.id === existing);
        return existingIndex > pointIndex;
      });
      if (insertAt >= 0) order.splice(insertAt, 0, id);
      else order.push(id);
    }
    const frozen = frozenTexts(order, next);
    this.ledger = setFrozenLines(next, frozen);
    this.order = order;
    this.frozen = frozen;
    this.reconcilePlan();
    const now = this.nowMs();
    for (const id of projection.restoreIds) {
      this.restoredAt.set(id, now);
      const number = /(\d+)/.exec(id)?.[1] ?? id;
      this.addEvent('Point ' + number + ' restored: there is time');
    }
    const snapshot = this.coverage.snapshot();
    const matching = matchingPoints(this.ledger, this.originals);
    this.script = buildScript(matching);
    this.coverage = new Coverage(buildScript(this.ledger.points, true));
    this.coverage.restore(snapshot);
    this.align = reanchorAlign(this.script, oldScript, oldAlign, this.nextPendingPointId());
    this.baseline = this.ledger;
    this.syncCurrentLineTracking();
  }

  protected pendingSkipped(
    ids: string[],
    currentId: string | undefined,
    targetId: string | undefined,
    positionBefore: number,
  ): string[] {
    const pending = ids.filter((id) => {
      const point = this.ledger.points.find((candidate) => candidate.id === id);
      return point?.status === 'pending';
    });
    if (!currentId || !targetId || currentId === targetId) {
      return pending;
    }
    const pointOrder = [...new Set(this.script.map((word) => word.pointId))];
    const currentIndex = pointOrder.indexOf(currentId);
    const targetIndex = pointOrder.indexOf(targetId);
    const firstCurrent = this.script.findIndex((word) => word.pointId === currentId);
    const startedInOrder = firstCurrent >= 0 && positionBefore > firstCurrent;
    if (startedInOrder && currentIndex >= 0 && targetIndex === currentIndex + 1) {
      return pending.filter((id) => id !== currentId);
    }
    return pending;
  }

  protected protectMustSay(): void {
    if (!this.paceMeasured || this.catchUpBusy) return;
    const result = runMustSayGuard({
      ledger: this.ledger, order: this.order, frozen: this.frozen,
      started: (id) => this.pointStarted(id), keep: (id) => this.isRestoreProtected(id),
      remainingWords: (id) => this.remainingWordsInPoint(id),
    });
    if (result.drops.length === 0) return;
    const oldScript = this.script;
    const oldAlign = this.align;
    this.ledger = setFrozenLines(result.ledger, result.frozen);
    this.order = result.order;
    this.frozen = result.frozen;
    this.reconcilePlan();
    if (result.drops.length > 0) this.guardDropped = true;
    for (const drop of result.drops) this.addEvent('dropped ' + drop.id + ' to protect ' + drop.protect);
    this.script = buildScript(matchingPoints(this.ledger, this.originals));
    this.align = reanchorAlign(this.script, oldScript, oldAlign, this.nextPendingPointId());
    this.baseline = this.ledger;
    this.syncCurrentLineTracking();
  }

  protected followSpeaker(skippedIds: string[]): void {
    const currentId = this.script[this.align.position - 1]?.pointId;
    if (!currentId) return;
    const current = this.ledger.points.find((point) => point.id === currentId);
    if (!current || current.status !== 'pending') return;
    let next = this.ledger;
    for (const id of skippedIds) {
      const point = next.points.find((candidate) => candidate.id === id);
      if (point?.status === 'pending' && !point.must) {
        next = markDropped(next, id, 'skip');
      }
    }
    const pending = new Set(pendingPoints(next).map((point) => point.id));
    const base = (this.order.length ? this.order : pendingPoints(next).map((point) => point.id))
      .filter((id) => pending.has(id));
    if (!base.includes(currentId)) base.unshift(currentId);
    const order = [currentId, ...base.filter((id) => id !== currentId)];
    const sameOrder = order.length === this.order.length && order.every((id, index) => id === this.order[index]);
    if (next === this.ledger && sameOrder) return;
    const frozen = frozenTexts(order, next);
    this.ledger = setFrozenLines(next, frozen);
    this.order = order;
    this.frozen = frozen;
    this.reconcilePlan();
    this.baseline = this.ledger;
    this.syncCurrentLineTracking();
  }

  protected pushSentenceWord(word: string): void {
    this.buffer.push(word);
    if (/[.!?]$/.test(word) || this.buffer.length >= SENTENCE_CAP) {
      this.ledger = markSpoken(this.ledger, this.buffer.join(' '));
      this.buffer = [];
    }
  }

  protected apply(schedule: Schedule): void {
    if (schedule.order.length === 0 && pendingPoints(this.ledger).length > 0) {
      return;
    }
    const oldScript = this.script;
    const oldAlign = this.align;
    const snapshot = this.coverage.snapshot();
    for (const id of schedule.drops) {
      this.ledger = markDropped(this.ledger, id, 'time');
    }
    this.order = schedule.order;
    this.frozen = frozenTexts(this.order, this.ledger);
    this.ledger = setFrozenLines(this.ledger, this.frozen);
    this.reconcilePlan();
    if (schedule.drops.length > 0) {
      const matching = matchingPoints(this.ledger, this.originals);
      this.script = buildScript(matching);
      this.coverage = new Coverage(buildScript(this.ledger.points, true));
      this.coverage.restore(snapshot);
      this.align = reanchorAlign(this.script, oldScript, oldAlign, this.nextPendingPointId());
    }
    this.baseline = this.ledger;
    this.syncCurrentLineTracking();
  }

  protected reconcilePlan(): void {
    if (this.order.length === 0) return;
    const pending = pendingPoints(this.ledger);
    const pendingIds = new Set(pending.map((point) => point.id));
    const order: string[] = [];
    const seen = new Set<string>();
    for (const id of this.order) {
      if (pendingIds.has(id) && !seen.has(id)) {
        order.push(id);
        seen.add(id);
      }
    }
    for (const point of pending) {
      if (!seen.has(point.id)) {
        order.push(point.id);
        seen.add(point.id);
      }
    }
    this.order = order;
    this.frozen = frozenTexts(order, this.ledger);
    this.ledger = setFrozenLines(this.ledger, this.frozen);
  }

  protected addEvent(text: string): void {
    const stamp = new Date().toISOString().slice(11, 19);
    this.events = [stamp + ' · ' + text, ...this.events];
  }

  protected nowMs(): number {
    return (this.deps.now ?? (() => performance.now()))();
  }
}
