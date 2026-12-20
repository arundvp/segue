import { advanceClock, countWords, cutTarget as cutLedgerTarget, pendingPoints, setFrozenLines, setState, wordBudget } from './ledger.ts';
import { alignWord, buildScript, fuzzyMatch, isCommon, normalize, reanchorAlign } from './aligner.ts';
import { requestCatchUpCandidate, shouldRewrite } from './planner.ts';
import type { CatchUpCandidate, CatchUpPoint } from './verifier.ts';
import { Coverage } from './coverage.ts';
import { canonicalizeWords } from './numbers.ts';
import { applyCatchUpToLedger, CATCH_UP_TIMEOUT_MS, catchUpAppliedEvent, catchUpRequest, currentFrozenIds, matchingPoints, runCatchUpWithTimeout, type CatchUpRequestInput } from './catchup.ts';
import { runBridge } from './session-bridge.ts';
import { SessionBase } from './session-base.ts';
export type { SessionDeps } from './session-base.ts';
const MIN_WORDS_FOR_DRIFT = 20;
const OFF_SCRIPT_DELAY_MS = 3000;
const BRIDGE_DELAY_MS = 1500;
const BRIDGE_COOLDOWN_MS = 10000;
const BRIDGE_RETURN_WORDS = 3;
const BRIDGE_MIN_TANGENT_WORDS = 6;
const MAX_BRIDGE_WORDS = 60;
const COOLDOWN_MS = 10000;
export class Session extends SessionBase {
  tick(seconds: number): void {
    this.ledger = advanceClock(this.ledger, seconds);
    this.markCompleted();
    this.measure();
    this.restoreDroppedPoints();
    this.maybeCatchUp();
    this.maybeRewrite();
    this.maybeBridge();
  }

  cutTarget(seconds: number): void {
    this.ledger = cutLedgerTarget(this.ledger, seconds);
    this.maybeCatchUp();
  }

  previewWords(words: string[]): void {
    if (this.ledger.state === 'OFF_SCRIPT') {
      this.preview = [];
      return;
    }
    this.syncCurrentLineTracking();
    this.preview = canonicalizeWords(words.filter((word) => word.trim() !== ''));
    this.markCompleted();
  }

  hear(words: string[]): void {
    this.paceTracker.record(words.length, this.ledger.elapsedSec);
    const canonical = canonicalizeWords(words);
    if (canonical.length > 0) this.lastHeardSec = this.ledger.elapsedSec;
    this.confirmedTarget = undefined;
    this.syncCurrentLineTracking();
    for (const raw of words) {
      this.spokenWords += 1;
      this.pushSentenceWord(raw);
    }
    for (const word of canonical) {
      if (this.consumeBridgeWord(word)) continue;
      const stateBefore = this.ledger.state;
      const positionBefore = this.align.position;
      const displayedId = stateBefore === 'OFF_SCRIPT' ? this.nextPendingPointId() : undefined;
      const currentId = stateBefore === 'OFF_SCRIPT'
        ? displayedId
        : this.script[positionBefore]?.pointId ?? this.script[positionBefore - 1]?.pointId;
      const heard = alignWord(
        this.align,
        word,
        this.script,
        stateBefore === 'OFF_SCRIPT' && displayedId ? { stayInPoint: displayedId } : undefined,
      );
      this.align = heard.state;
      if (stateBefore !== 'OFF_SCRIPT') {
        if (heard.state.unmatched > 0) {
          this.missWords = [...this.missWords, word].slice(-MAX_BRIDGE_WORDS);
        } else {
          this.missWords = [];
        }
      }
      const confirmed = this.confirmedTargetFromAlignment(positionBefore);
      if (confirmed) this.confirmedTarget = confirmed;
      if (stateBefore === 'OFF_SCRIPT') {
        if (heard.state.position > positionBefore) {
          for (const index of heard.state.matched) {
            const entry = this.script[index];
            if (index < heard.state.position && entry?.pointId === currentId) {
              this.coverage.observe(currentId, entry.word);
            }
          }
        }
      } else {
        const recent = heard.state.recent;
        const lastRecent = recent.length > 0 ? recent[recent.length - 1] : null;
        const matchedId = normalize(word) !== '' && lastRecent !== null
          ? this.script[lastRecent]?.pointId
          : undefined;
        this.coverage.observe(matchedId && matchedId !== currentId ? matchedId : currentId, word);

        const positionAfter = this.align.position;
        const newLineId = positionAfter > positionBefore
          ? this.script[positionAfter - 1]?.pointId
          : undefined;
        if (newLineId && newLineId !== currentId) {
          let lineStart = positionAfter - 1;
          while (lineStart > 0 && this.script[lineStart - 1]?.pointId === newLineId) {
            lineStart -= 1;
          }
          const matchedSet = new Set(this.align.matched);
          let content = 0;
          let matchedContent = 0;
          for (let index = lineStart; index < positionAfter; index += 1) {
            const entry = this.script[index];
            if (!entry || entry.pointId !== newLineId || isCommon(entry.word)) continue;
            content += 1;
            if (matchedSet.has(index)) matchedContent += 1;
          }
          if (content > 0 && matchedContent * 2 >= content) {
            for (let index = lineStart; index < positionAfter; index += 1) {
              const entry = this.script[index];
              if (entry?.pointId === newLineId) this.coverage.observe(newLineId, entry.word);
            }
          }
        }
      }
      let event = heard.event;
      if (heard.event === 'SKIPPED') {
        if (stateBefore === 'OFF_SCRIPT') {
          event = 'OFF_SCRIPT';
        } else {
          const targetId = this.script[this.align.position - 1]?.pointId;
          const passed = this.pendingSkipped(heard.skipped, currentId, targetId, positionBefore);
          if (passed.length > 0) {
            this.recordSkipped(passed);
            this.followSpeaker(passed);
          } else {
            event = 'ON_SCRIPT';
          }
        }
      }
      if (event !== 'ON_SCRIPT') {
        this.ledger = setState(this.ledger, event);
      } else if (this.ledger.state !== 'ON_SCRIPT') {
        this.ledger = setState(this.ledger, 'ON_SCRIPT');
      }
      if (this.ledger.state !== stateBefore) {
        if (this.ledger.state === 'ON_SCRIPT') {
          this.offSince = null;
          this.offScriptFinalized = [];
          this.offScriptWords = [];
          this.missWords = [];
          this.offScriptWordTotal = 0;
          this.lastFinalized = null;
          this.replannedOff = false;
          this.bridgeEndLogged = false;
        } else if (this.ledger.state === 'OFF_SCRIPT' && stateBefore !== 'OFF_SCRIPT') {
          this.offSince = this.nowMs();
          this.offSinceElapsedSec = this.ledger.elapsedSec;
          this.replannedOff = false;
          this.bridgeEndLogged = false;
          this.offScriptWordTotal = 0;
          this.offScriptFinalized = [];
          const last = this.lastFinalized;
          if (last) {
            const heard = new Set(canonical.map(normalize).filter(Boolean));
            const overlap = last.parts.some((part) =>
              part.split(/\s+/).some((word) => {
                const normalized = normalize(word);
                return normalized !== '' && !isCommon(normalized) && heard.has(normalized);
              }),
            );
            const recent = last.elapsedSec === this.ledger.elapsedSec || this.nowMs() - last.now <= 1000;
            const scriptWords = new Set(this.script.map((entry) => normalize(entry.word)));
            const finalized = last.parts.flatMap((part) => part.split(/\s+/).map(normalize).filter(Boolean));
            const content = finalized.filter((word) => !isCommon(word));
            const inScript = content.filter((word) => scriptWords.has(word)).length;
            const likelyTangent = content.length > 0 && inScript / content.length < 0.5;
            if ((recent && overlap) || likelyTangent) {
              this.offScriptFinalized = [...last.parts].slice(-3);
            }
          }
        } else if (stateBefore === 'ON_SCRIPT' || this.offSince === null) {
          this.offSince = this.nowMs();
          this.offSinceElapsedSec = this.ledger.elapsedSec;
          this.replannedOff = false;
        }
      }
      if (this.ledger.state === 'OFF_SCRIPT') {
        if (stateBefore !== 'OFF_SCRIPT') {
          this.offScriptWords = [...this.missWords].slice(-MAX_BRIDGE_WORDS);
          this.offScriptWordTotal = this.missWords.length;
          this.missWords = [];
        } else {
          this.offScriptWords = [...this.offScriptWords, word].slice(-MAX_BRIDGE_WORDS);
          this.offScriptWordTotal += 1;
        }
      } else {
        this.offScriptWords = [];
        if (this.ledger.state !== 'ON_SCRIPT') this.missWords = [];
      }
    }
    this.markCompleted();
    this.measure();
    if (pendingPoints(this.ledger).length === 0) this.restoreDroppedPoints();
    this.maybeCatchUp();
    this.maybeRewrite();
    this.maybeBridge();
  }

  addFinalSentence(text: string): void {
    const parts = text.split(/(?<=[.!?])\s+/).map((part) => part.trim()).filter(Boolean);
    if (parts.length === 0) {
      return;
    }
    this.confirmedTarget = undefined;
    this.lastHeardSec = this.ledger.elapsedSec;
    this.finalSpoken = [...this.finalSpoken, ...parts].slice(-3);
    this.lastFinalized = { parts, elapsedSec: this.ledger.elapsedSec, now: this.nowMs() };
    if (this.ledger.state === 'OFF_SCRIPT') {
      this.offScriptFinalized = [...this.offScriptFinalized, ...parts].slice(-3);
    }
    const pointId = this.trackerPointId();
    for (const part of parts) {
      this.transcript = [...this.transcript, part];
      if (this.ledger.state !== 'OFF_SCRIPT') {
        for (const word of canonicalizeWords(part.split(/\s+/).filter(Boolean))) {
          this.coverage.observe(pointId, word);
        }
      }
    }
    this.markCompleted();
    if (pendingPoints(this.ledger).length === 0) this.restoreDroppedPoints();
    this.maybeBridge();
  }
  private maybeCatchUp(): void {
    if (this.catchUpBusy || !this.catchUpDue()) {
      return;
    }
    this.guardDropped = false;
    const request = catchUpRequest(this.ledger, this.order, this.frozen, this.originals, this.nextPointStarted());
    let preDropped: string[] = [];
    if (request.dropIds.length > 0) {
      preDropped = this.applyCatchUp({ lines: [], drops: [] }, request.eligible, request.dropIds).dropped;
    }
    if (request.eligible.length === 0) {
      return;
    }
    this.lastCatchUpAt = this.nowMs();
    this.lastCatchUpBudget = request.budget;
    this.catchUps += 1;
    void this.runCatchUp(request, preDropped);
  }

  private async runCatchUp(request: CatchUpRequestInput, preDropped: string[] = []): Promise<void> {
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
        const dropped = [...new Set([...preDropped, ...applied.dropped])];
        this.model = result.reply?.model ?? '';
        this.rewriteMs = result.reply?.totalMs ?? 0;
        this.caughtUpMs = Math.round(this.nowMs() - started);
        const label = result.repaired ? 'catch-up repaired' : 'catch-up applied';
        this.addEvent(catchUpAppliedEvent(request.mode, { ...applied, dropped }, this.caughtUpMs, this.model, label));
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
      this.catchUpBusy = false;
      this.rewriting = this.bridgeBusy;
    }
  }

  private applyCatchUp(
    candidate: CatchUpCandidate,
    eligible: CatchUpPoint[],
    dropIds: string[],
    budget?: number,
  ): { shortened: number; lines: Array<{ id: string; text: string }>; dropped: string[] } {
    const oldScript = this.script;
    const oldAlign = this.align;
    this.reconcilePlan();
    const frozenIds = currentFrozenIds(this.ledger, this.order);
    const nextId = frozenIds[1];
    const nextStarted = nextId === undefined ? true : this.pointStarted(nextId);
    const lockedIds = [frozenIds[0], ...(nextId && nextStarted ? [nextId] : [])]
      .filter((id): id is string => id !== undefined);
    const result = applyCatchUpToLedger(
      this.ledger,
      eligible,
      candidate,
      this.originals,
      frozenIds,
      dropIds,
      budget,
      frozenIds[0],
      lockedIds,
    );
    this.ledger = setFrozenLines(result.ledger, result.frozen);
    this.order = result.orderIds;
    this.frozen = result.frozen;
    this.reconcilePlan();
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
    this.align = reanchorAlign(this.script, oldScript, oldAlign, this.nextPendingPointId());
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
    const sustained = this.offSince !== null && !this.replannedOff && now - this.offSince >= delay;
    const drift = this.spokenWords >= MIN_WORDS_FOR_DRIFT && shouldRewrite(this.baseline, this.ledger);
    if ((!sustained && !drift) || now - this.lastRewriteAt < cooldown) {
      return;
    }
    this.replannedOff = this.offSince !== null;
    this.lastRewriteAt = now;
    this.baseline = this.ledger;
    this.apply(this.schedulePlan());
  }

  private maybeBridge(): void {
    const now = this.nowMs();
    this.updateBridgeCard();
    if (this.bridgeBusy) {
      if (this.ledger.state !== 'OFF_SCRIPT') this.cancelBridgeRequest();
      return;
    }
    if (this.ledger.state !== 'OFF_SCRIPT' || this.offSince === null) return;
    if (this.bridgeAtEnd()) {
      if (!this.bridgeEndLogged) {
        this.bridgeEndLogged = true;
        this.addEvent('Off script at the end: nothing left to bridge to');
      }
      return;
    }
    if (this.bridgeText !== '') return;
    if (this.tangentWordCount() < BRIDGE_MIN_TANGENT_WORDS) return;
    const delay = this.deps.bridgeDelayMs ?? this.deps.offScriptDelayMs ?? BRIDGE_DELAY_MS;
    const waitedMs = now - this.offSince;
    const waitedElapsedMs = (this.ledger.elapsedSec - this.offSinceElapsedSec) * 1000;
    if (Math.max(waitedMs, waitedElapsedMs) < delay) return;
    const cooldown = this.deps.bridgeCooldownMs ?? BRIDGE_COOLDOWN_MS;
    const sinceMs = now - this.lastBridgeAt;
    const sinceElapsedMs = (this.ledger.elapsedSec - this.lastBridgeElapsedSec) * 1000;
    if (Math.max(sinceMs, sinceElapsedMs) < cooldown) return;
    const nextId = this.nextPendingPointId();
    if (!nextId) return;
    const next = this.ledger.points.find((point) => point.id === nextId);
    if (!next || countWords(next.text) < 5) return;
    this.lastBridgeAt = now;
    this.lastBridgeElapsedSec = this.ledger.elapsedSec;
    void this.requestBridge(nextId);
  }

  private tangentWordCount(): number {
    const finalized = this.offScriptFinalized.reduce((sum, sentence) => sum + countWords(sentence), 0);
    return Math.max(finalized, this.offScriptWords.length);
  }

  private bridgeSpoken(): string[] {
    if (this.offScriptFinalized.length > 0) return [...this.offScriptFinalized];
    const words = this.offScriptWords.join(' ').trim();
    return words === '' ? [] : [words];
  }

  private currentBridgePointId(): string | undefined {
    const confirmed = this.align.position - 1;
    if (confirmed >= 0) return this.script[confirmed]?.pointId;
    return this.script[this.align.position]?.pointId ?? pendingPoints(this.ledger)[0]?.id;
  }

  private bridgeAtEnd(): boolean {
    const pending = pendingPoints(this.ledger);
    if (pending.length === 0) return true;
    const currentId = this.currentBridgePointId();
    if (!currentId) return false;
    const currentIndex = this.ledger.points.findIndex((point) => point.id === currentId);
    if (currentIndex < 0) return false;
    const current = this.ledger.points[currentIndex];
    if (current.credited && currentIndex === this.ledger.points.length - 1) return true;
    const hasPendingAfter = this.ledger.points.some((point, index) =>
      index > currentIndex && point.status === 'pending',
    );
    return !hasPendingAfter;
  }

  private updateBridgeCard(): void {
    if (this.bridgeText === '') return;
    const returned = this.bridgeTargetId !== undefined &&
      this.matchedWordsInPoint(this.bridgeTargetId) - this.bridgeMatchedBase >= BRIDGE_RETURN_WORDS;
    if (returned) this.clearBridgeCard();
  }

  private consumeBridgeWord(word: string): boolean {
    if (this.bridgeText === '' || this.bridgeWords.length === 0) return false;
    const heard = normalize(word);
    if (!heard) return false;
    const expected = this.bridgeWords[this.bridgeReadIndex];
    if (expected && (heard === expected || fuzzyMatch(heard, expected))) {
      this.bridgeReadIndex += 1;
      return true;
    }
    if (this.bridgeReadIndex > 0 && (heard === this.bridgeWords[0] || fuzzyMatch(heard, this.bridgeWords[0]))) {
      this.bridgeReadIndex = 1;
      return true;
    }
    return false;
  }

  private cancelBridgeRequest(): void {
    if (!this.bridgeBusy) return;
    this.bridgeToken += 1;
    this.bridgeBusy = false;
    this.rewriting = this.catchUpBusy;
    this.addEvent('Bridge not needed: you came back');
  }

  private async requestBridge(nextId: string): Promise<void> {
    this.bridgeBusy = true;
    this.rewriting = true;
    this.error = '';
    const token = ++this.bridgeToken;
    const matchedAtRequest = this.matchedWordsInPoint(nextId);
    let result: Awaited<ReturnType<typeof runBridge>>;
    try {
      result = await runBridge({
        ledger: this.ledger,
        order: [nextId, ...this.order.filter((id) => id !== nextId)],
        finalSpoken: this.bridgeSpoken(),
        bridgeFn: this.deps.bridgeFn,
        nowMs: () => this.nowMs(),
      });
    } finally {
      if (token === this.bridgeToken) {
        this.bridgeBusy = false;
        this.rewriting = this.catchUpBusy;
      }
    }
    if (token !== this.bridgeToken) return;
    const returned = this.ledger.state !== 'OFF_SCRIPT' ||
      pendingPoints(this.ledger).length === 0 ||
      this.matchedWordsInPoint(nextId) - matchedAtRequest >= BRIDGE_RETURN_WORDS;
    if (returned) {
      this.addEvent('Bridge not needed: you came back');
      return;
    }
    if (this.bridgeAtEnd()) {
      if (!this.bridgeEndLogged) {
        this.bridgeEndLogged = true;
        this.addEvent('Off script at the end: nothing left to bridge to');
      }
      return;
    }
    if (!result) return;
    this.model = result.model;
    this.rewriteMs = result.rewriteMs;
    if (!result.shown) {
      this.addEvent('bridge skipped: ' + (result.error || 'it did not pass the check'));
      return;
    }
    this.bridgeText = result.bridgeText;
    this.bridgeWords = result.bridgeText.split(/\s+/).map(normalize).filter(Boolean);
    this.bridgeReadIndex = 0;
    this.bridgeTargetId = result.nextPointId;
    this.bridgeMatchedBase = this.matchedWordsInPoint(result.nextPointId);
    const shownAt = this.nowMs();
    const driftMs = this.offSince === null
      ? 0
      : Math.max(
          Math.round(shownAt - this.offSince),
          Math.round((this.ledger.elapsedSec - this.offSinceElapsedSec) * 1000),
        );
    this.addEvent(
      'bridge shown: ' + result.bridgeText +
      ' · model ' + Math.round(result.rewriteMs) + ' ms' +
      ' · drift ' + driftMs + ' ms',
    );
  }
}
