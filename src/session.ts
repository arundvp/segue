import {
  advanceClock, countWords, createLedger, cutTarget as cutLedgerTarget, markSaid, markSpoken,
  pendingPoints, setFrozenLines, setPace, setState, wordBudget, type Ledger, type PointInput,
} from './ledger.ts';
import { alignWord, buildScript, initialAlignState, type AlignState, type ScriptWord } from './aligner.ts';
import { requestBridge, schedule, shouldRewrite, type BridgeOutcome } from './planner.ts';
import type { Schedule } from './verifier.ts';
import { Coverage } from './coverage.ts';
import { canonicalizeWords } from './numbers.ts';
import { chipsFor, plannedForDisplay, repeatsPoint, nextOrder, frozenTexts, FROZEN_COUNT, type SessionState } from './view.ts';

export interface SessionDeps {
  now?: () => number; offScriptDelayMs?: number; cooldownMs?: number;
  bridgeFn?: (input: { ledger: Ledger; spoken: string[]; nextText: string }) => Promise<BridgeOutcome>;
}

const SENTENCE_CAP = 25, MIN_WORDS_FOR_DRIFT = 20, MIN_WORDS_FOR_PACE = 10, MIN_SECONDS_FOR_PACE = 5;
const MIN_PACE = 60, MAX_PACE = 300, OFF_SCRIPT_DELAY_MS = 3000, COOLDOWN_MS = 10000;
const CATCH_UP_COOLDOWN_MS = 15000, CATCH_UP_MIN_BUDGET = 30, CATCH_UP_OVER_BUDGET = 0.1;

export class Session {
  private ledger: Ledger; private baseline: Ledger;
  private align: AlignState = initialAlignState(); private script: ScriptWord[]; private coverage: Coverage;
  private buffer: string[] = []; private transcript: string[] = []; private finalSpoken: string[] = [];
  private order: string[] = []; private frozen: string[] = []; private missedIds: string[] = [];
  private bridgeText = ''; private model = ''; private rewriteMs = 0; private rewriting = false; private error = '';
  private spokenWords = 0; private offSince: number | null = null; private lastRewriteAt = Number.NEGATIVE_INFINITY;
  private lastCatchUpAt = Number.NEGATIVE_INFINITY; private catchUps = 0;

  constructor(points: PointInput[], targetSec: number, private deps: SessionDeps = {}) {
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
      frozen: this.order.length ? this.frozen : pending.slice(0, FROZEN_COUNT).map((point) => point.text),
      missed: this.missedIds.map((id) => ledger.points.find((point) => point.id === id)?.text ?? '').filter(Boolean),
      planned: plannedForDisplay(order, ledger),
      chips: chipsFor(ledger, order),
      bridge: this.bridgeText, partial: this.buffer.join(' '), transcript: this.transcript,
      model: this.model, rewriteMs: this.rewriteMs, rewriting: this.rewriting, error: this.error, keptReason: '',
    };
  }

  tick(seconds: number): void {
    this.ledger = advanceClock(this.ledger, seconds);
    this.measure(); this.maybeRewrite(); this.maybeCatchUp();
  }

  get catchUpCount(): number { return this.catchUps; }

  cutTarget(seconds: number): void {
    this.ledger = cutLedgerTarget(this.ledger, seconds);
    this.maybeCatchUp();
  }

  catchUpDue(): boolean {
    if (this.ledger.state !== 'ON_SCRIPT') return false;
    const budget = wordBudget(this.ledger);
    if (budget < CATCH_UP_MIN_BUDGET) return false;
    if (this.afterFrozenWords() <= budget * (1 + CATCH_UP_OVER_BUDGET)) return false;
    return this.nowMs() - this.lastCatchUpAt >= CATCH_UP_COOLDOWN_MS;
  }

  hear(words: string[]): void {
    for (const raw of words) {
      this.spokenWords += 1;
      this.pushSentenceWord(raw);
    }
    for (const word of canonicalizeWords(words)) {
      const stateBefore = this.ledger.state;
      const heard = alignWord(this.align, word, this.script);
      this.align = heard.state;
      this.coverage.observe(word);
      if (heard.event === 'SKIPPED') this.recordSkipped(heard.skipped);
      if (heard.event !== 'ON_SCRIPT') this.ledger = setState(this.ledger, heard.event);
      else if (this.ledger.state !== 'ON_SCRIPT') this.ledger = setState(this.ledger, 'ON_SCRIPT');
      if (this.ledger.state !== stateBefore) {
        this.offSince = this.ledger.state !== 'ON_SCRIPT' ? (this.offSince ?? this.nowMs()) : null;
      }
    }
    this.markCompleted();
    this.measure(); this.maybeRewrite(); this.maybeCatchUp();
  }

  addFinalSentence(text: string): void {
    const parts = text.split(/(?<=[.!?])\s+/).map((part) => part.trim()).filter(Boolean);
    if (parts.length === 0) return;
    this.finalSpoken = [...this.finalSpoken, ...parts].slice(-3);
    for (const part of parts) {
      this.transcript = [...this.transcript, part];
      for (const word of canonicalizeWords(part.split(/\s+/).filter(Boolean))) this.coverage.observe(word);
    }
    this.markCompleted();
  }
  stop(): void {}

  private markCompleted(): void {
    const { said } = this.coverage.completion(this.ledger, this.align.matched);
    for (const id of said) this.ledger = markSaid(this.ledger, id);
    if (said.length > 0 && this.order.length > 0) { this.order = nextOrder(this.order, this.ledger); this.frozen = frozenTexts(this.order, this.ledger); this.ledger = setFrozenLines(this.ledger, this.frozen); }
    if (pendingPoints(this.ledger).length === 0) this.bridgeText = '';
    this.missedIds = this.missedIds.filter((id) => this.ledger.points.some((p) => p.id === id && p.must && p.status === 'pending'));
  }

  private recordSkipped(ids: string[]): void {
    for (const id of ids) {
      const point = this.ledger.points.find((candidate) => candidate.id === id);
      if (point?.must && point.status === 'pending' && !this.missedIds.includes(id)) this.missedIds = [...this.missedIds, id];
    }
  }
  private afterFrozenWords(): number {
    const pending = pendingPoints(this.ledger);
    const order = this.order.length ? this.order : pending.map((point) => point.id);
    const frozen = new Set(order.slice(0, FROZEN_COUNT));
    return pending.filter((point) => !frozen.has(point.id)).reduce((total, point) => total + countWords(point.text), 0);
  }

  private maybeCatchUp(): void {
    if (!this.catchUpDue()) return;
    this.lastCatchUpAt = this.nowMs();
    this.catchUps += 1;
  }

  private measure(): void {
    if (this.spokenWords < MIN_WORDS_FOR_PACE || this.ledger.elapsedSec < MIN_SECONDS_FOR_PACE) return;
    const pace = (this.spokenWords / this.ledger.elapsedSec) * 60;
    this.ledger = setPace(this.ledger, Math.min(MAX_PACE, Math.max(MIN_PACE, pace)));
  }

  private pushSentenceWord(word: string): void {
    this.buffer.push(word);
    if (/[.!?]$/.test(word) || this.buffer.length >= SENTENCE_CAP) {
      const sentence = this.buffer.join(' ');
      this.ledger = markSpoken(this.ledger, sentence);
      this.buffer = [];
    }
  }

  private maybeRewrite(): void {
    if (pendingPoints(this.ledger).length === 0 || wordBudget(this.ledger) <= 0) return;
    const now = this.nowMs();
    const delay = this.deps.offScriptDelayMs ?? OFF_SCRIPT_DELAY_MS;
    const cooldown = this.deps.cooldownMs ?? COOLDOWN_MS;
    const sustained = this.offSince !== null && now - this.offSince >= delay;
    const drift = this.spokenWords >= MIN_WORDS_FOR_DRIFT && shouldRewrite(this.baseline, this.ledger);
    if ((!sustained && !drift) || now - this.lastRewriteAt < cooldown) return;
    this.offSince = null;
    this.lastRewriteAt = now;
    const wasOff = this.ledger.state !== 'ON_SCRIPT';
    this.baseline = this.ledger;
    this.apply(schedule(this.ledger));
    if (wasOff) void this.bridge();
  }

  private async bridge(): Promise<void> {
    const nextId = this.order[0];
    const next = this.ledger.points.find((point) => point.id === nextId);
    if (!next || next.text.trim().split(/\s+/).filter(Boolean).length < 5) return;
    this.rewriting = true; this.error = '';
    const started = this.nowMs();
    try {
      const outcome = await (this.deps.bridgeFn ?? requestBridge)({
        ledger: this.ledger,
        spoken: this.finalSpoken.length > 0 ? this.finalSpoken : this.ledger.spoken,
        nextText: next.text,
      });
      this.rewriting = false; this.model = outcome.model;
      this.rewriteMs = Math.round(this.nowMs() - started);
      const text = outcome.text.trim();
      if (outcome.ok && !repeatsPoint(text, next.text)) this.bridgeText = text;
      else if (outcome.ok) { this.bridgeText = ''; this.error = 'bridge rejected: repeats the next point'; }
      else this.error = 'bridge rejected: ' + (outcome.failure ?? 'check');
    } catch (error) {
      this.rewriting = false;
      this.error = error instanceof Error ? error.message : String(error);
    }
  }

  private apply(schedule: Schedule): void {
    if (schedule.order.length === 0 && pendingPoints(this.ledger).length > 0) return;
    this.order = schedule.order;
    this.bridgeText = '';
    this.frozen = this.order.slice(0, FROZEN_COUNT).map((id) => this.ledger.points.find((point) => point.id === id)?.text ?? '');
    this.ledger = setFrozenLines(this.ledger, this.frozen);
    this.baseline = this.ledger;
  }
  private nowMs(): number {
    return (this.deps.now ?? (() => performance.now()))();
  }
}
