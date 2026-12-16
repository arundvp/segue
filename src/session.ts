import { advanceClock, cutTarget as cutLedgerTarget, pendingPoints, setFrozenLines, setState, wordBudget } from './ledger.ts';
import { alignWord, buildScript } from './aligner.ts';
import { requestBridge, requestCatchUpCandidate, schedule, shouldRewrite } from './planner.ts';
import type { CatchUpCandidate, CatchUpPoint } from './verifier.ts';
import { Coverage } from './coverage.ts';
import { canonicalizeWords } from './numbers.ts';
import { applyCatchUpToLedger, catchUpAppliedEvent, catchUpRequest, currentFrozenIds, rewindAlign, runCatchUpWithRepair, type CatchUpRequestInput } from './catchup.ts';
import { repeatsPoint } from './view.ts';
import { SessionBase } from './session-base.ts';
export type { SessionDeps } from './session-base.ts';
const MIN_WORDS_FOR_DRIFT = 20;
const OFF_SCRIPT_DELAY_MS = 3000;
const COOLDOWN_MS = 10000;
export class Session extends SessionBase {
  tick(seconds: number): void {
    this.ledger = advanceClock(this.ledger, seconds);
    this.measure();
    this.maybeCatchUp();
    this.maybeRewrite();
  }

  cutTarget(seconds: number): void {
    this.ledger = cutLedgerTarget(this.ledger, seconds);
    this.maybeCatchUp();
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
      if (heard.event === 'SKIPPED') {
        this.recordSkipped(heard.skipped);
      }
      if (heard.event !== 'ON_SCRIPT') {
        this.ledger = setState(this.ledger, heard.event);
      } else if (this.ledger.state !== 'ON_SCRIPT') {
        this.ledger = setState(this.ledger, 'ON_SCRIPT');
      }
      if (this.ledger.state !== stateBefore) {
        this.offSince = this.ledger.state !== 'ON_SCRIPT' ? (this.offSince ?? this.nowMs()) : null;
      }
    }
    this.markCompleted();
    this.measure();
    this.maybeCatchUp();
    this.maybeRewrite();
  }

  addFinalSentence(text: string): void {
    const parts = text.split(/(?<=[.!?])\s+/).map((part) => part.trim()).filter(Boolean);
    if (parts.length === 0) {
      return;
    }
    this.finalSpoken = [...this.finalSpoken, ...parts].slice(-3);
    for (const part of parts) {
      this.transcript = [...this.transcript, part];
      for (const word of canonicalizeWords(part.split(/\s+/).filter(Boolean))) {
        this.coverage.observe(word);
      }
    }
    this.markCompleted();
  }
  private maybeCatchUp(): void {
    if (this.catchUpBusy || !this.catchUpDue()) {
      return;
    }
    const request = catchUpRequest(this.ledger, this.order, this.frozen, this.originals);
    if (request.eligible.length === 0) {
      this.applyCatchUp({ lines: [], drops: [] }, [], request.dropIds);
      return;
    }
    this.lastCatchUpAt = this.nowMs();
    this.lastCatchUpBudget = request.budget;
    this.catchUps += 1;
    void this.runCatchUp(request);
  }

  private async runCatchUp(request: CatchUpRequestInput): Promise<void> {
    this.catchUpBusy = true;
    this.rewriting = true;
    this.keptReason = '';
    this.caughtUpMs = null;
    this.error = '';
    this.model = '';
    this.rewriteMs = 0;
    const started = this.nowMs();
    const fn = this.deps.catchUpFn ?? requestCatchUpCandidate;
    const log = this.deps.log ?? ((line: string) => console.log(line));
    try {
      const result = await runCatchUpWithRepair(
        { points: request.eligible, budget: request.budget },
        this.ledger,
        fn,
        log,
      );
      if (result.ok) {
        const applied = this.applyCatchUp(result.candidate, request.eligible, request.dropIds);
        this.model = result.reply?.model ?? '';
        this.rewriteMs = result.reply?.totalMs ?? 0;
        this.caughtUpMs = Math.round(this.nowMs() - started);
        const label = result.repaired ? 'catch-up repaired' : 'catch-up applied';
        this.addEvent(catchUpAppliedEvent(request.mode, applied, this.caughtUpMs, this.model, label));
      } else {
        this.apply(schedule(this.ledger));
        this.keptReason = 'kept original (' + result.reason + ')';
        this.addEvent('catch-up ' + this.keptReason);
      }
    } catch (error) {
      this.apply(schedule(this.ledger));
      this.keptReason = 'kept original (' + (error instanceof Error ? error.message : String(error)) + ')';
      this.addEvent('catch-up ' + this.keptReason);
    } finally {
      this.rewriting = false;
      this.catchUpBusy = false;
    }
  }

  private applyCatchUp(candidate: CatchUpCandidate, eligible: CatchUpPoint[], dropIds: string[]): { shortened: number; lines: Array<{ id: string; text: string }>; dropped: string[] } {
    const oldScript = this.script;
    const oldPosition = this.align.position;
    const frozenIds = currentFrozenIds(this.ledger, this.order);
    const result = applyCatchUpToLedger(this.ledger, eligible, candidate, this.originals, frozenIds, dropIds);
    this.ledger = setFrozenLines(result.ledger, result.frozen);
    this.order = result.orderIds;
    this.frozen = result.frozen;
    for (const id of result.shortened) {
      this.shortened.add(id);
    }
    const snapshot = this.coverage.snapshot();
    this.script = buildScript(this.ledger.points);
    this.coverage = new Coverage(buildScript(this.ledger.points, true));
    this.coverage.restore(snapshot);
    this.align = rewindAlign(this.script, oldScript, oldPosition);
    this.baseline = this.ledger;
    return { shortened: result.shortened.length, lines: result.lines, dropped: result.dropped };
  }

  private maybeRewrite(): void {
    this.protectMustSay();
    if (this.catchUpBusy || pendingPoints(this.ledger).length === 0 || wordBudget(this.ledger) <= 0) {
      return;
    }
    const now = this.nowMs();
    const delay = this.deps.offScriptDelayMs ?? OFF_SCRIPT_DELAY_MS;
    const cooldown = this.deps.cooldownMs ?? COOLDOWN_MS;
    const sustained = this.offSince !== null && now - this.offSince >= delay;
    const drift = this.spokenWords >= MIN_WORDS_FOR_DRIFT && shouldRewrite(this.baseline, this.ledger);
    if ((!sustained && !drift) || now - this.lastRewriteAt < cooldown) {
      return;
    }
    this.offSince = null;
    this.lastRewriteAt = now;
    const wasOff = this.ledger.state !== 'ON_SCRIPT';
    this.baseline = this.ledger;
    this.apply(schedule(this.ledger));
    if (wasOff) {
      void this.bridge();
    }
  }

  private async bridge(): Promise<void> {
    const next = this.ledger.points.find((point) => point.id === this.order[0]);
    if (!next || next.text.trim().split(/\s+/).filter(Boolean).length < 5) {
      return;
    }
    this.rewriting = true;
    this.error = '';
    const started = this.nowMs();
    try {
      const outcome = await (this.deps.bridgeFn ?? requestBridge)({
        ledger: this.ledger,
        spoken: this.finalSpoken.length > 0 ? this.finalSpoken : this.ledger.spoken,
        nextText: next.text,
      });
      this.rewriting = false;
      this.model = outcome.model;
      this.rewriteMs = Math.round(this.nowMs() - started);
      const text = outcome.text.trim();
      if (outcome.ok && !repeatsPoint(text, next.text)) {
        this.bridgeText = text;
        this.addEvent('bridge shown: ' + text);
      } else if (outcome.ok) {
        this.bridgeText = '';
        this.error = 'bridge rejected: repeats the next point';
      } else {
        this.error = 'bridge rejected: ' + (outcome.failure ?? 'check');
      }
    } catch (error) {
      this.rewriting = false;
      this.error = error instanceof Error ? error.message : String(error);
    }
  }
}
