import { advanceClock, createLedger, cutTarget as cutLedgerTarget, markSaid, markSpoken, pendingPoints, setFrozenLines, setPace, setState, wordBudget, type Ledger, type PointInput } from './ledger.ts';
import { alignWord, buildScript, initialAlignState, type AlignState, type ScriptWord } from './aligner.ts';
import { requestBridge, requestCatchUpCandidate, schedule, shouldRewrite, type BridgeOutcome, type CatchUpReply } from './planner.ts';
import type { CatchUpCandidate, CatchUpPoint, Schedule } from './verifier.ts';
import { Coverage } from './coverage.ts';
import { canonicalizeWords } from './numbers.ts';
import { afterFrozenPoints, afterFrozenWords, applyCatchUpToLedger, catchUpPoints, currentFrozenIds, displayedFrozenTexts, rewindAlign, runCatchUpSet } from './catchup.ts';
import { chipsFor, plannedForDisplay, repeatsPoint, nextOrder, frozenTexts, type SessionState } from './view.ts';

export interface SessionDeps {
  now?: () => number; offScriptDelayMs?: number; cooldownMs?: number; log?: (line: string) => void;
  bridgeFn?: (input: { ledger: Ledger; spoken: string[]; nextText: string }) => Promise<BridgeOutcome>;
  catchUpFn?: (input: { points: CatchUpPoint[]; budget: number }) => Promise<CatchUpReply>;
}

const SENTENCE_CAP = 25, MIN_WORDS_FOR_DRIFT = 20, MIN_WORDS_FOR_PACE = 10, MIN_SECONDS_FOR_PACE = 5;
const MIN_PACE = 60, MAX_PACE = 300, OFF_SCRIPT_DELAY_MS = 3000, COOLDOWN_MS = 10000;
const CATCH_UP_COOLDOWN_MS = 15000, CATCH_UP_MIN_BUDGET = 30, CATCH_UP_OVER_BUDGET = 0.1;

export class Session {
  private ledger: Ledger; private baseline: Ledger;
  private align: AlignState = initialAlignState(); private script: ScriptWord[]; private coverage: Coverage;
  private buffer: string[] = []; private transcript: string[] = []; private finalSpoken: string[] = [];
  private order: string[] = []; private frozen: string[] = []; private missedIds: string[] = [];
  private originals = new Map<string, string>(); private shortened = new Set<string>();
  private bridgeText = ''; private model = ''; private rewriteMs = 0; private rewriting = false; private error = '';
  private keptReason = ''; private caughtUpMs: number | null = null;
  private spokenWords = 0; private offSince: number | null = null; private lastRewriteAt = Number.NEGATIVE_INFINITY;
  private lastCatchUpAt = Number.NEGATIVE_INFINITY; private catchUps = 0; private catchUpBusy = false;
  private deps: SessionDeps;

  constructor(points: PointInput[], targetSec: number, deps: SessionDeps = {}) {
    this.deps = deps;
    this.ledger = createLedger(points, targetSec); this.baseline = this.ledger;
    this.script = buildScript(this.ledger.points); this.coverage = new Coverage(this.script);
  }

  get state(): SessionState {
    const { ledger } = this;
    const pending = pendingPoints(ledger);
    const order = this.order.length ? this.order : pending.map((point) => point.id);
    return {
      ledger, frozen: displayedFrozenTexts(ledger, this.order, this.frozen), planned: plannedForDisplay(order, ledger, this.shortened),
      missed: this.missedIds.map((id) => ledger.points.find((point) => point.id === id)?.text ?? '').filter(Boolean),
      chips: chipsFor(ledger, order), bridge: this.bridgeText, partial: this.buffer.join(' '), transcript: this.transcript,
      model: this.model, rewriteMs: this.rewriteMs, rewriting: this.rewriting, error: this.error,
      keptReason: this.keptReason, caughtUpMs: this.caughtUpMs,
    };
  }

  tick(seconds: number): void {
    this.ledger = advanceClock(this.ledger, seconds);
    this.measure(); this.maybeCatchUp(); this.maybeRewrite();
  }
  get catchUpCount(): number { return this.catchUps; }
  cutTarget(seconds: number): void { this.ledger = cutLedgerTarget(this.ledger, seconds); this.maybeCatchUp(); }

  catchUpDue(): boolean {
    if (this.ledger.state !== 'ON_SCRIPT') return false;
    const budget = wordBudget(this.ledger);
    if (budget < CATCH_UP_MIN_BUDGET || afterFrozenWords(this.ledger, this.order) <= budget * (1 + CATCH_UP_OVER_BUDGET)) return false;
    return this.nowMs() - this.lastCatchUpAt >= CATCH_UP_COOLDOWN_MS;
  }

  hear(words: string[]): void {
    for (const raw of words) { this.spokenWords += 1; this.pushSentenceWord(raw); }
    for (const word of canonicalizeWords(words)) {
      const stateBefore = this.ledger.state;
      const heard = alignWord(this.align, word, this.script);
      this.align = heard.state; this.coverage.observe(word);
      if (heard.event === 'SKIPPED') this.recordSkipped(heard.skipped);
      if (heard.event !== 'ON_SCRIPT') this.ledger = setState(this.ledger, heard.event);
      else if (this.ledger.state !== 'ON_SCRIPT') this.ledger = setState(this.ledger, 'ON_SCRIPT');
      if (this.ledger.state !== stateBefore) this.offSince = this.ledger.state !== 'ON_SCRIPT' ? (this.offSince ?? this.nowMs()) : null;
    }
    this.markCompleted(); this.measure(); this.maybeCatchUp(); this.maybeRewrite();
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

  private maybeCatchUp(): void {
    if (this.catchUpBusy || !this.catchUpDue()) return;
    this.lastCatchUpAt = this.nowMs(); this.catchUps += 1; void this.runCatchUp();
  }

  private async runCatchUp(): Promise<void> {
    this.catchUpBusy = true; this.rewriting = true; this.keptReason = ''; this.caughtUpMs = null;
    this.error = ''; this.model = ''; this.rewriteMs = 0;
    const started = this.nowMs();
    const eligible = catchUpPoints(afterFrozenPoints(this.ledger, this.order), this.originals);
    const budget = wordBudget(this.ledger);
    const fn = this.deps.catchUpFn ?? requestCatchUpCandidate;
    const log = this.deps.log ?? ((line: string) => console.log(line));
    try {
      const result = await runCatchUpSet({ points: eligible, budget }, this.ledger, fn, log);
      if (result.ok) {
        this.applyCatchUp(result.candidate, eligible);
        this.model = result.reply?.model ?? ''; this.rewriteMs = result.reply?.totalMs ?? 0;
        this.caughtUpMs = Math.round(this.nowMs() - started);
      } else {
        this.apply(schedule(this.ledger)); this.keptReason = 'kept original (' + result.reason + ')';
      }
    } catch (error) {
      this.apply(schedule(this.ledger));
      this.keptReason = 'kept original (' + (error instanceof Error ? error.message : String(error)) + ')';
    } finally {
      this.rewriting = false; this.catchUpBusy = false;
    }
  }

  private applyCatchUp(candidate: CatchUpCandidate, eligible: CatchUpPoint[]): void {
    const oldScript = this.script; const oldPosition = this.align.position;
    const result = applyCatchUpToLedger(this.ledger, eligible, candidate, this.originals, currentFrozenIds(this.ledger, this.order));
    this.ledger = setFrozenLines(result.ledger, result.frozen);
    this.order = result.orderIds; this.frozen = result.frozen;
    for (const id of result.shortened) this.shortened.add(id);
    this.script = buildScript(this.ledger.points); this.coverage = new Coverage(this.script);
    this.align = rewindAlign(this.script, oldScript, oldPosition); this.baseline = this.ledger;
  }

  private measure(): void {
    if (this.spokenWords < MIN_WORDS_FOR_PACE || this.ledger.elapsedSec < MIN_SECONDS_FOR_PACE) return;
    const pace = (this.spokenWords / this.ledger.elapsedSec) * 60;
    this.ledger = setPace(this.ledger, Math.min(MAX_PACE, Math.max(MIN_PACE, pace)));
  }

  private pushSentenceWord(word: string): void {
    this.buffer.push(word);
    if (/[.!?]$/.test(word) || this.buffer.length >= SENTENCE_CAP) {
      this.ledger = markSpoken(this.ledger, this.buffer.join(' ')); this.buffer = [];
    }
  }

  private maybeRewrite(): void {
    if (this.catchUpBusy || pendingPoints(this.ledger).length === 0 || wordBudget(this.ledger) <= 0) return;
    const now = this.nowMs();
    const delay = this.deps.offScriptDelayMs ?? OFF_SCRIPT_DELAY_MS;
    const cooldown = this.deps.cooldownMs ?? COOLDOWN_MS;
    const sustained = this.offSince !== null && now - this.offSince >= delay;
    const drift = this.spokenWords >= MIN_WORDS_FOR_DRIFT && shouldRewrite(this.baseline, this.ledger);
    if ((!sustained && !drift) || now - this.lastRewriteAt < cooldown) return;
    this.offSince = null; this.lastRewriteAt = now;
    const wasOff = this.ledger.state !== 'ON_SCRIPT';
    this.baseline = this.ledger; this.apply(schedule(this.ledger));
    if (wasOff) void this.bridge();
  }

  private async bridge(): Promise<void> {
    const next = this.ledger.points.find((point) => point.id === this.order[0]);
    if (!next || next.text.trim().split(/\s+/).filter(Boolean).length < 5) return;
    this.rewriting = true; this.error = '';
    const started = this.nowMs();
    try {
      const outcome = await (this.deps.bridgeFn ?? requestBridge)({
        ledger: this.ledger, spoken: this.finalSpoken.length > 0 ? this.finalSpoken : this.ledger.spoken, nextText: next.text,
      });
      this.rewriting = false; this.model = outcome.model; this.rewriteMs = Math.round(this.nowMs() - started);
      const text = outcome.text.trim();
      if (outcome.ok && !repeatsPoint(text, next.text)) this.bridgeText = text;
      else if (outcome.ok) { this.bridgeText = ''; this.error = 'bridge rejected: repeats the next point'; }
      else this.error = 'bridge rejected: ' + (outcome.failure ?? 'check');
    } catch (error) {
      this.rewriting = false; this.error = error instanceof Error ? error.message : String(error);
    }
  }

  private apply(schedule: Schedule): void {
    if (schedule.order.length === 0 && pendingPoints(this.ledger).length > 0) return;
    this.order = schedule.order; this.bridgeText = '';
    this.frozen = frozenTexts(this.order, this.ledger);
    this.ledger = setFrozenLines(this.ledger, this.frozen); this.baseline = this.ledger;
  }
  private nowMs(): number { return (this.deps.now ?? (() => performance.now()))(); }
}