export interface LimiterOptions {
  perMinute?: number;
  dailyCap?: number;
  now?: () => number;
}

export type LimitResult = { ok: true } | { ok: false; message: string };

const MINUTE_MS = 60_000;

export class CallLimiter {
  private readonly perMinute: number;
  private readonly dailyCap: number;
  private readonly now: () => number;
  private readonly recentByIp = new Map<string, number[]>();
  private day = '';
  private dayCount = 0;

  constructor(options: LimiterOptions = {}) {
    this.perMinute = options.perMinute ?? 30;
    this.dailyCap = options.dailyCap ?? 500;
    this.now = options.now ?? (() => Date.now());
  }

  check(ip: string): LimitResult {
    const now = this.now();
    const day = new Date(now).toISOString().slice(0, 10);
    if (this.day !== day) {
      this.day = day;
      this.dayCount = 0;
    }
    if (this.dayCount >= this.dailyCap) {
      return { ok: false, message: 'The daily limit for model calls has been reached. Try again tomorrow.' };
    }
    const cutoff = now - MINUTE_MS;
    const recent = (this.recentByIp.get(ip) ?? []).filter((stamp) => stamp > cutoff);
    if (recent.length >= this.perMinute) {
      this.recentByIp.set(ip, recent);
      return { ok: false, message: 'Too many model calls right now. Wait a minute and try again.' };
    }
    recent.push(now);
    this.recentByIp.set(ip, recent);
    this.dayCount += 1;
    this.prune(cutoff);
    return { ok: true };
  }

  private prune(cutoff: number): void {
    if (this.recentByIp.size <= 1000) return;
    for (const [ip, stamps] of this.recentByIp) {
      if (stamps.length === 0 || stamps[stamps.length - 1] <= cutoff) {
        this.recentByIp.delete(ip);
      }
    }
  }
}
