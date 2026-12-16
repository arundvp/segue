import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import { createApp, type AppOptions } from '../server/index';
import { safeCodeEqual } from '../server/access';

function sse(text: string): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"model":"m","choices":[{"delta":{"content":"' + text + '"}}]}\n\n'));
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

async function withServer(options: AppOptions, run: (base: string) => Promise<void>): Promise<void> {
  const server = createApp(options).listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const { port } = server.address() as AddressInfo;
  try {
    await run('http://127.0.0.1:' + port);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const postPlan = (base: string, headers: Record<string, string> = {}) =>
  fetch(base + '/plan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ prompt: 'hello' }),
  });

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('access code', () => {
  it('compares codes without leaking the input length', () => {
    expect(safeCodeEqual('secret', 'secret')).toBe(true);
    expect(safeCodeEqual('secret', 'secre')).toBe(false);
    expect(safeCodeEqual('secret', 'different')).toBe(false);
  });

  it('rejects config and plan without the header', async () => {
    const options: AppOptions = {
      apiKey: 'k', accessCode: 'secret', log: () => {},
      fetchImpl: async () => sse('Hello'),
    };
    await withServer(options, async (base) => {
      expect((await fetch(base + '/config')).status).toBe(401);
      expect((await fetch(base + '/config', { headers: { 'x-access-code': 'wrong' } })).status).toBe(401);
      expect((await postPlan(base)).status).toBe(401);
      const malformed = await fetch(base + '/plan', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'not json',
      });
      expect(malformed.status).toBe(401);
      expect((await postPlan(base, { 'x-access-code': 'secret' })).status).toBe(200);
      expect((await fetch(base + '/config', { headers: { 'x-access-code': 'secret' } })).status).toBe(200);
    });
  });

  it('requires the header on transcribe when it is enabled', async () => {
    vi.stubEnv('FIREWORKS_API_KEY', '');
    await withServer({ accessCode: 'secret', log: () => {} }, async (base) => {
      const audio = new Uint8Array(320);
      const without = await fetch(base + '/transcribe', {
        method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: audio,
      });
      expect(without.status).toBe(401);
      const withCode = await fetch(base + '/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'audio/wav', 'x-access-code': 'secret' },
        body: audio,
      });
      expect(withCode.status).toBe(500);
    });
  });
});
