import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp, type AppOptions } from '../server/index';
import { listenHost, parseDailyCallCap, shouldEnableTranscribe, shouldEnableWs } from '../server/runtime';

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

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('production server', () => {
  it('answers healthz with 200', async () => {
    await withServer({ log: () => {} }, async (base) => {
      const response = await fetch(base + '/healthz');
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true });
    });
  });

  it('serves the built page from dist', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'segue-dist-'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>Segue test</title>');
    try {
      await withServer({ distDir: dir, log: () => {} }, async (base) => {
        const response = await fetch(base + '/');
        expect(response.status).toBe(200);
        expect(await response.text()).toContain('Segue test');
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('disables transcribe in production unless explicitly enabled', async () => {
    vi.stubEnv('FIREWORKS_API_KEY', '');
    await withServer({ production: true, enableTranscribe: false, log: () => {} }, async (base) => {
      const response = await fetch(base + '/transcribe', {
        method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: new Uint8Array(320),
      });
      expect(response.status).toBe(404);
    });
    await withServer({ production: true, enableTranscribe: true, log: () => {} }, async (base) => {
      const response = await fetch(base + '/transcribe', {
        method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: new Uint8Array(320),
      });
      expect(response.status).toBe(500);
    });
  });

  it('uses production defaults for host, speech flags and the daily cap', () => {
    expect(listenHost(true)).toBe('0.0.0.0');
    expect(listenHost(false)).toBe('127.0.0.1');
    expect(parseDailyCallCap(undefined)).toBe(500);
    expect(parseDailyCallCap('12')).toBe(12);
    expect(parseDailyCallCap('nonsense')).toBe(500);
    vi.stubEnv('ENABLE_TRANSCRIBE', '');
    vi.stubEnv('ENABLE_WS', '');
    expect(shouldEnableTranscribe(true)).toBe(false);
    expect(shouldEnableWs(true)).toBe(false);
    vi.stubEnv('ENABLE_TRANSCRIBE', 'true');
    vi.stubEnv('ENABLE_WS', 'true');
    expect(shouldEnableTranscribe(true)).toBe(true);
    expect(shouldEnableWs(true)).toBe(true);
    expect(shouldEnableTranscribe(false)).toBe(true);
    expect(shouldEnableWs(false)).toBe(true);
  });
});
