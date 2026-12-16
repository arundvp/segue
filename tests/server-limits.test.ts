import { describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/index';
import { CallLimiter } from '../server/limits';

function sse(): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"model":"m","choices":[{"delta":{"content":"Hi"}}]}\n\n'));
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

describe('CallLimiter', () => {
  it('allows 30 calls per minute per IP by default and resets after the window', () => {
    let now = 1_000_000;
    const limiter = new CallLimiter({ now: () => now });
    for (let i = 0; i < 30; i += 1) expect(limiter.check('1.1.1.1').ok).toBe(true);
    const blocked = limiter.check('1.1.1.1');
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.message).toMatch(/Too many model calls/);
    expect(limiter.check('2.2.2.2').ok).toBe(true);
    now += 60_001;
    expect(limiter.check('1.1.1.1').ok).toBe(true);
  });

  it('enforces the daily cap across IPs and resets on a new day', () => {
    let now = Date.UTC(2026, 11, 16, 10, 0, 0);
    const limiter = new CallLimiter({ dailyCap: 2, now: () => now });
    expect(limiter.check('1.1.1.1').ok).toBe(true);
    expect(limiter.check('2.2.2.2').ok).toBe(true);
    now += 61_000;
    const blocked = limiter.check('3.3.3.3');
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.message).toMatch(/daily limit/);
    now = Date.UTC(2026, 11, 17, 10, 0, 0);
    expect(limiter.check('3.3.3.3').ok).toBe(true);
  });
});

describe('POST /plan rate limit response', () => {
  it('returns 429 with a friendly message after the minute limit', async () => {
    const server = createApp({
      apiKey: 'k',
      perMinute: 1,
      log: () => {},
      fetchImpl: async () => sse(),
    }).listen(0);
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const { port } = server.address() as AddressInfo;
    const base = 'http://127.0.0.1:' + port;
    const post = () => fetch(base + '/plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'hi' }),
    });
    try {
      expect((await post()).status).toBe(200);
      const limited = await post();
      expect(limited.status).toBe(429);
      expect((await limited.json()).error).toMatch(/Too many model calls/);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
