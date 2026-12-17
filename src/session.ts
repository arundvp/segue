import { advanceClock, cutTarget as cutLedgerTarget, pendingPoints, setFrozenLines, setState, wordBudget } from './ledger.ts';
import { alignWord, buildScript } from './aligner.ts';
import { requestCatchUpCandidate, shouldRewrite } from './planner.ts';
import type { CatchUpCandidate, CatchUpPoint } from './verifier.ts';
import { Coverage } from './coverage.ts';
import { canonicalizeWords } from './numbers.ts';
import { applyCatchUpToLedger, CATCH_UP_TIMEOUT_MS, catchUpAppliedEvent, catchUpRequest, currentFrozenIds, matchingPoints, rewindAlign, runCatchUpWithTimeout, type CatchUpRequestInput } from './catchup.ts';
import { runBridge } from './session-bridge.ts';
import { SessionBase } from './session-base.ts';
export type { SessionDeps } from './session-base.ts';
const MIN_WORDS_FOR_DRIFT = 20;
const OFF_SCRIPT_DELAY_MS = 3000;
const COOLDOWN_MS = 10000;
export class Session extends SessionBase {
  tick(seconds: number): void {
    this.ledger = advanceClock(this.ledger, seconds);
    this.markCompleted();
    this.measure();
    this.restoreDroppedPoints();
    this.maybeCatchUp();
    this.maybeRewrite();
  }

  cutTarget(seconds: number): void {
    this.ledger = cutLedgerTarget(this.ledger, seconds);
    this.maybeCatchUp();
  }

  hear(words: string[]): void {
    this.paceTracker.record(words.length, this.ledger.elapsedSec);
    const canonical = canonicalizeWords(words);
    if (canonical.length > 0) this.lastHeardSec = this.ledger.elapsedSec;
    this.confirmedTarget = undefined;
    for (const raw of words) {
      this.spokenWords += 1;
      this.pushSentenceWord(raw);
    }
    for (const word of canonical) {
      const stateBefore = this.ledger.state;
      const positionBefore = this.align.position;
      const currentId = this.script[positionBefore]?.pointId ?? this.script[positionBefore - 1]?.pointId;
      const heard = alignWord(this.align, word, this.script);
      this.align = heard.state;
      const confirmed = this.confirmedTargetFromAlignment(positionBefore);
      if (confirmed) this.confirmedTarget = confirmed;
      this.coverage.observe(currentId, word);
      let event = heard.event;
      if (heard.event === 'SKIPPED') {
        const targetId = this.script[this.align.position - 1]?.pointId;
        const passed = this.pendingSkipped(heard.skipped, currentId, targetId, positionBefore);
        if (passed.length > 0) {
          this.recordSkipped(passed);
          this.followSpeaker(passed);
        } else {
          event = 'ON_SCRIPT';
        }
      }
      if (event !== 'ON_SCRIPT') {
        this.ledger = setState(this.ledger, event);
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
    this.confirmedTarget = undefined;
    this.lastHeardSec = this.ledger.elapsedSec;
    this.finalSpoken = [...this.finalSpoken, ...parts].slice(-3);
    const pointId = this.trackerPointId();
    for (const part of parts) {
      this.transcript = [...this.transcript, part];
      for (const word of canonicalizeWords(part.split(/\s+/).filter(Boolean))) {
        this.coverage.observe(pointId, word);
      }
    }
    this.markCompleted();
  }
  private maybeCatchUp(): void {
    if (this.catchUpBusy || !this.catchUpDue()) {
      return;
    }
    const request = catchUpRequest(this.ledger, this.order, this.frozen, this.originals);
    if (request.dropIds.length > 0) {
      this.applyCatchUp({ lines: [], drops: [] }, request.eligible, request.dropIds);
    }
    if (request.eligible.length === 0) {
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
      const result = await runCatchUpWithTimeout(
        { points: request.eligible, budget: request.budget },
        this.ledger,
        fn,
        log,
        this.deps.catchUpTimeoutMs ?? CATCH_UP_TIMEOUT_MS,
      );
      if (result.timedOut) {
        this.apply(this.schedulePlan());
        this.addEvent('catch-up timed out, used plain plan');
        log(JSON.stringify({ message: 'catch-up timed out, used plain plan' }));
      } else if (result.ok) {
        const applied = this.applyCatchUp(result.candidate, request.eligible, request.dropIds, request.budget);
        this.model = result.reply?.model ?? '';
        this.rewriteMs = result.reply?.totalMs ?? 0;
        this.caughtUpMs = Math.round(this.nowMs() - started);
        const label = result.repaired ? 'catch-up repaired' : 'catch-up applied';
        this.addEvent(catchUpAppliedEvent(request.mode, applied, this.caughtUpMs, this.model, label));
      } else {
        this.apply(this.schedulePlan());
        this.keptReason = 'kept original (' + result.reason + ')';
        this.addEvent('catch-up ' + this.keptReason);
      }
    } catch (error) {
      this.apply(this.schedulePlan());
      this.keptReason = 'kept original (' + (error instanceof Error ? error.message : String(error)) + ')';
      this.addEvent('catch-up ' + this.keptReason);
    } finally {
      this.rewriting = false;
      this.catchUpBusy = false;
    }
  }

  private applyCatchUp(
    candidate: CatchUpCandidate,
    eligible: CatchUpPoint[],
    dropIds: string[],
    budget?: number,
  ): { shortened: number; lines: Array<{ id: string; text: string }>; dropped: string[] } {
    const oldScript = this.script;
    const oldPosition = this.align.position;
    const frozenIds = currentFrozenIds(this.ledger, this.order);
    const result = applyCatchUpToLedger(this.ledger, eligible, candidate, this.originals, frozenIds, dropIds, budget);
    this.ledger = setFrozenLines(result.ledger, result.frozen);
    this.order = result.orderIds;
    this.frozen = result.frozen;
    for (const id of result.shortened) {
      this.shortened.add(id);
    }
    for (const id of result.dropped) {
      this.shortened.delete(id);
    }
    const snapshot = this.coverage.snapshot();
    const matching = matchingPoints(this.ledger, this.originals);
    this.script = buildScript(matching);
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
    this.apply(this.schedulePlan());
    if (wasOff) {
      void this.bridge();
    }
  }

  private async bridge(): Promise<void> {
    this.rewriting = true;
    this.error = '';
    const result = await runBridge({
      ledger: this.ledger,
      order: this.order,
      finalSpoken: this.finalSpoken,
      bridgeFn: this.deps.bridgeFn,
      nowMs: () => this.nowMs(),
    });
    this.rewriting = false;
    if (!result) return;
    this.bridgeText = result.bridgeText;
    this.model = result.model;
    this.rewriteMs = result.rewriteMs;
    if (result.shown) this.addEvent('bridge shown: ' + result.bridgeText);
    else this.addEvent('bridge skipped: ' + (result.error || 'it did not pass the check'));
  }
}
