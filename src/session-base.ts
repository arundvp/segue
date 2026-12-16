import {
  createLedger, markDropped, markSaid, markSpoken, pendingPoints, setFrozenLines, setPace,
  type Ledger, type PointInput,
} from './ledger.ts';
import { buildScript, initialAlignState, type AlignState, type ScriptWord } from './aligner.ts';
import type { BridgeOutcome, CatchUpReply } from './planner.ts';
import type { CatchUpPoint, Schedule } from './verifier.ts';
import { Coverage } from './coverage.ts';
import { afterFrozenBudget, afterFrozenWords, displayedFrozenTexts } from './catchup.ts';
import { chipsFor, frozenTexts, nextOrder, plannedForDisplay, type SessionState } from './view.ts';

export interface SessionDeps {
  now?: () => number;
  offScriptDelayMs?: number;
  cooldownMs?: number;
  log?: (line: string) => void;
  bridgeFn?: (input: { ledger: Ledger; spoken: string[]; nextText: string }) => Promise<BridgeOutcome>;
  catchUpFn?: (input: { points: CatchUpPoint[]; budget: number }) => Promise<CatchUpReply>;
}

const SENTENCE_CAP = 25;
const MIN_WORDS_FOR_PACE = 10;
const MIN_SECONDS_FOR_PACE = 5;
const MIN_PACE = 60;
const MAX_PACE = 300;
const CATCH_UP_COOLDOWN_MS = 15000;
const CATCH_UP_OVER_BUDGET = 0.1;

export class SessionBase {
  protected ledger: Ledger;
  protected baseline: Ledger;
  protected align: AlignState = initialAlignState();
  protected script: ScriptWord[];
  protected coverage: Coverage;
  protected buffer: string[] = [];
  protected transcript: string[] = [];
  protected finalSpoken: string[] = [];
  protected order: string[] = [];
  protected frozen: string[] = [];
  protected missedIds: string[] = [];
  protected originals = new Map<string, string>();
  protected shortened = new Set<string>();
  protected bridgeText = '';
  protected model = '';
  protected rewriteMs = 0;
  protected rewriting = false;
  protected error = '';
  protected keptReason = '';
  protected caughtUpMs: number | null = null;
  protected spokenWords = 0;
  protected offSince: number | null = null;
  protected lastRewriteAt = Number.NEGATIVE_INFINITY;
  protected lastCatchUpAt = Number.NEGATIVE_INFINITY;
  protected catchUps = 0;
  protected catchUpBusy = false;
  protected events: string[] = [];
  protected deps: SessionDeps;

  constructor(points: PointInput[], targetSec: number, deps: SessionDeps = {}) {
    this.deps = deps;
    this.ledger = createLedger(points, targetSec);
    this.baseline = this.ledger;
    this.script = buildScript(this.ledger.points);
    this.coverage = new Coverage(this.script);
  }

  get state(): SessionState {
    const { ledger } = this;
    const pending = pendingPoints(ledger);
    const order = this.order.length ? this.order : pending.map((point) => point.id);
    return {
      ledger,
      frozen: displayedFrozenTexts(ledger, this.order, this.frozen),
      missed: this.missedIds
        .map((id) => ledger.points.find((point) => point.id === id)?.text ?? '')
        .filter(Boolean),
      planned: plannedForDisplay(order, ledger, this.shortened),
      chips: chipsFor(ledger, order),
      bridge: this.bridgeText,
      partial: this.buffer.join(' '),
      transcript: this.transcript,
      events: this.events,
      model: this.model,
      rewriteMs: this.rewriteMs,
      rewriting: this.rewriting,
      error: this.error,
      keptReason: this.keptReason,
      caughtUpMs: this.caughtUpMs,
    };
  }

  get catchUpCount(): number {
    return this.catchUps;
  }

  catchUpDue(): boolean {
    if (this.ledger.state !== 'ON_SCRIPT') {
      return false;
    }
    const budget = afterFrozenBudget(this.ledger, displayedFrozenTexts(this.ledger, this.order, this.frozen));
    if (afterFrozenWords(this.ledger, this.order) <= budget * (1 + CATCH_UP_OVER_BUDGET)) {
      return false;
    }
    return this.nowMs() - this.lastCatchUpAt >= CATCH_UP_COOLDOWN_MS;
  }

  stop(): void {}

  protected markCompleted(): void {
    const { said } = this.coverage.completion(this.ledger, this.align.matched);
    for (const id of said) {
      this.ledger = markSaid(this.ledger, id);
      const point = this.ledger.points.find((candidate) => candidate.id === id);
      this.addEvent('point said ' + id + (point ? ': ' + point.text : ''));
    }
    if (said.length > 0) {
      const indices = said
        .map((id) => this.ledger.points.findIndex((point) => point.id === id))
        .filter((index) => index >= 0);
      const furthest = Math.max(...indices, -1);
      for (let index = 0; index < furthest; index += 1) {
        const point = this.ledger.points[index];
        if (point.status === 'pending' && !point.must) {
          this.ledger = markDropped(this.ledger, point.id);
        }
      }
    }
    if (said.length > 0 && this.order.length > 0) {
      this.order = nextOrder(this.order, this.ledger);
      this.frozen = frozenTexts(this.order, this.ledger);
      this.ledger = setFrozenLines(this.ledger, this.frozen);
    }
    if (pendingPoints(this.ledger).length === 0) {
      this.bridgeText = '';
    }
    this.missedIds = this.missedIds.filter((id) =>
      this.ledger.points.some((point) => point.id === id && point.must && point.status === 'pending'),
    );
  }

  protected recordSkipped(ids: string[]): void {
    for (const id of ids) {
      const point = this.ledger.points.find((candidate) => candidate.id === id);
      if (point?.must && point.status === 'pending' && !this.missedIds.includes(id)) {
        this.missedIds = [...this.missedIds, id];
      }
    }
  }

  protected measure(): void {
    if (this.spokenWords < MIN_WORDS_FOR_PACE || this.ledger.elapsedSec < MIN_SECONDS_FOR_PACE) {
      return;
    }
    const pace = (this.spokenWords / this.ledger.elapsedSec) * 60;
    this.ledger = setPace(this.ledger, Math.min(MAX_PACE, Math.max(MIN_PACE, pace)));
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
    for (const id of schedule.drops) {
      this.ledger = markDropped(this.ledger, id);
    }
    this.order = schedule.order;
    this.bridgeText = '';
    this.frozen = frozenTexts(this.order, this.ledger);
    this.ledger = setFrozenLines(this.ledger, this.frozen);
    this.baseline = this.ledger;
  }

  protected addEvent(text: string): void {
    const stamp = new Date().toISOString().slice(11, 19);
    this.events = [stamp + ' · ' + text, ...this.events];
  }

  protected nowMs(): number {
    return (this.deps.now ?? (() => performance.now()))();
  }
}