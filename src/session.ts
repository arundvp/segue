import {
  advanceClock,
  createLedger,
  markSaid,
  markSpoken,
  pendingPoints,
  wordBudget,
  setFrozenLines,
  setPace,
  setState,
  type Ledger,
  type PointInput,
} from './ledger.ts';
import {
  alignWord,
  buildScript,
  initialAlignState,
  type AlignState,
  type ScriptWord,
} from './aligner.ts';
import { plan, shouldRewrite, type PlannerInput, type PlanOutcome } from './planner.ts';
import type { Schedule } from './verifier.ts';
import { chipsFor, plannedForDisplay, FROZEN_COUNT, type SessionState } from './view.ts';

export interface SessionDeps {
  planFn?: (input: PlannerInput) => Promise<PlanOutcome>;
  now?: () => number;
  offScriptDelayMs?: number;
  cooldownMs?: number;
}

const SENTENCE_CAP = 25;
const MIN_WORDS_FOR_DRIFT = 20;
const MIN_WORDS_FOR_PACE = 10;
const MIN_SECONDS_FOR_PACE = 5;
const MIN_PACE = 60;
const MAX_PACE = 300;
const OFF_SCRIPT_DELAY_MS = 3000;
const COOLDOWN_MS = 10000;

export class Session {
  private ledger: Ledger;
  private baseline: Ledger;
  private align: AlignState = initialAlignState();
  private script: ScriptWord[];
  private lastIndex = new Map<string, number>();
  private buffer: string[] = [];
  private order: string[] = [];
  private frozen: string[] = [];
  private model = '';
  private rewriteMs = 0;
  private rewriting = false;
  private error = '';
  private keptReason = '';
  private missed: string[] = [];
  private spokenWords = 0;
  private generation = 0;
  private offSince: number | null = null;
  private lastRewriteAt = Number.NEGATIVE_INFINITY;
  private controller: AbortController | null = null;

  constructor(
    points: PointInput[],
    targetSec: number,
    private deps: SessionDeps = {},
  ) {
    this.ledger = createLedger(points, targetSec);
    this.baseline = this.ledger;
    this.script = buildScript(this.ledger.points);
    this.script.forEach((word, index) => this.lastIndex.set(word.pointId, index));
  }

  get state(): SessionState {
    const { ledger, frozen, model, rewriteMs, rewriting, error, keptReason, missed } = this;
    return {
      ledger, frozen, model, rewriteMs, rewriting, error, keptReason, missed,
      planned: plannedForDisplay(this.order, this.ledger),
      chips: chipsFor(this.ledger, this.order),
    };
  }

  tick(seconds: number): void {
    this.ledger = advanceClock(this.ledger, seconds);
    this.measure();
    this.maybeRewrite();
  }

  hear(words: string[]): void {
    for (const raw of words) {
      const stateBefore = this.ledger.state;
      this.spokenWords += 1;
      this.pushSentenceWord(raw);
      const heard = alignWord(this.align, raw, this.script);
      this.align = heard.state;
      if (heard.missed.length > 0) this.missed = [...this.missed, ...heard.missed].slice(-100);
      const matched = heard.position > 0 ? this.script[heard.position - 1] : undefined;
      if (matched && this.lastIndex.get(matched.pointId) === heard.position - 1) {
        this.ledger = markSaid(this.ledger, matched.pointId);
      }
      if (heard.event !== 'ON_SCRIPT') {
        this.ledger = setState(this.ledger, heard.event);
      } else if (this.ledger.state !== 'ON_SCRIPT') {
        this.ledger = setState(this.ledger, 'ON_SCRIPT');
      }
      if (this.ledger.state !== stateBefore) {
        const off = this.ledger.state !== 'ON_SCRIPT';
        this.offSince = off ? (this.offSince ?? this.nowMs()) : null;
      }
    }
    this.measure();
    this.maybeRewrite();
  }

  stop(): void {
    this.controller?.abort();
  }

  private measure(): void {
    if (this.spokenWords < MIN_WORDS_FOR_PACE || this.ledger.elapsedSec < MIN_SECONDS_FOR_PACE) {
      return;
    }
    const pace = (this.spokenWords / this.ledger.elapsedSec) * 60;
    this.ledger = setPace(this.ledger, Math.min(MAX_PACE, Math.max(MIN_PACE, pace)));
  }

  private pushSentenceWord(word: string): void {
    this.buffer.push(word);
    if (/[.!?]$/.test(word) || this.buffer.length >= SENTENCE_CAP) {
      this.ledger = markSpoken(this.ledger, this.buffer.join(' '));
      this.buffer = [];
    }
  }

  private maybeRewrite(): void {
    if (wordBudget(this.ledger) <= 0) {
      return;
    }
    const now = this.nowMs();
    const delay = this.deps.offScriptDelayMs ?? OFF_SCRIPT_DELAY_MS;
    const cooldown = this.deps.cooldownMs ?? COOLDOWN_MS;
    const sustained = this.offSince !== null && now - this.offSince >= delay;
    const drift =
      this.spokenWords >= MIN_WORDS_FOR_DRIFT && shouldRewrite(this.baseline, this.ledger);
    if ((!sustained && !drift) || now - this.lastRewriteAt < cooldown) {
      return;
    }
    // One rewrite per episode, with the drift baseline moved to now.
    this.offSince = null;
    this.lastRewriteAt = now;
    this.baseline = this.ledger;
    void this.rewrite();
  }

  private nowMs(): number {
    return (this.deps.now ?? (() => performance.now()))();
  }

  private async rewrite(): Promise<void> {
    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;
    const generation = (this.generation += 1);
    this.rewriting = true;
    this.error = '';
    const started = this.nowMs();

    try {
      const outcome = await (this.deps.planFn ?? plan)({ ledger: this.ledger, planUrl: '/plan', signal: controller.signal });
      if (generation !== this.generation) return;
      this.keptReason = '';
      if (outcome.kept) {
        this.keptReason = outcome.failure ?? 'kept current plan';
      } else {
        this.apply(outcome.schedule);
      }
      this.model = outcome.replies.at(-1)?.model ?? '';
      this.rewriteMs = Math.round(this.nowMs() - started);
    } catch (error) {
      if (generation === this.generation && !controller.signal.aborted) {
        this.error = error instanceof Error ? error.message : String(error);
      }
    } finally {
      if (generation === this.generation) this.rewriting = false;
    }
  }

  private apply(schedule: Schedule): void {
    if (schedule.order.length === 0 && pendingPoints(this.ledger).length > 0) {
      this.keptReason = 'nothing scheduled';
      return;
    }
    this.order = schedule.order;
    this.frozen = this.order
      .slice(0, FROZEN_COUNT)
      .map((id) => this.ledger.points.find((point) => point.id === id)?.text ?? '');
    this.ledger = setState(setFrozenLines(this.ledger, this.frozen), 'ON_SCRIPT');
    this.baseline = this.ledger;
  }
}
