import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import { createApp, plan, type AppOptions } from '../server/index';

function sse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

const okStream = () =>
  sse([
    'data: {"model":"auto-2026-12","choices":[{"delta":{"content":"Hello"}}]}\n',
    '\ndata: {"choices":[{"delta":{"content":" wor',
    'ld"}}]}\n\ndata: {"choices":[{"delta":{}}],"usage":{"completion_tokens":7}}\n',
    '\ndata: [DONE]\n\n',
  ]);

async function withServer(
  options: AppOptions,
  run: (base: string) => Promise<void>,
): Promise<void> {
  const server = createApp(options).listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const { port } = server.address() as AddressInfo;
  try {
    await run('http://127.0.0.1:' + port);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const post = (base: string, body: unknown) =>
  fetch(base + '/plan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('POST /plan', () => {
  it('forwards the prompt to the Fireworks chat endpoint', async () => {
    let seenUrl = '';
    let seenInit: RequestInit | undefined;
    const fake: typeof fetch = async (input, init) => {
      seenUrl = String(input);
      seenInit = init;
      return okStream();
    };

    await withServer({ apiKey: 'test-key', fetchImpl: fake, log: () => {} }, async (base) => {
      const res = await post(base, { prompt: 'say hi' });
      expect(res.status).toBe(200);
    });

    expect(seenUrl).toBe('https://api.fireworks.ai/inference/v1/chat/completions');
    const headers = seenInit?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer test-key');
    expect(headers['Content-Type']).toBe('application/json');
    const sent = JSON.parse(String(seenInit?.body));
    expect(sent.model).toBe('auto');
    expect(sent.stream).toBe(true);
    expect(sent.messages).toEqual([{ role: 'user', content: 'say hi' }]);
  });

  it('assembles streamed text across chunk boundaries', async () => {
    const fake: typeof fetch = async () => okStream();
    await withServer({ apiKey: 'k', fetchImpl: fake, log: () => {} }, async (base) => {
      const body = await (await post(base, { prompt: 'p' })).json();
      expect(body.text).toBe('Hello world');
      expect(body.model).toBe('auto-2026-12');
      expect(body.outputTokens).toBe(7);
      expect(body.ttftMs).toBeGreaterThanOrEqual(0);
      expect(body.totalMs).toBeGreaterThanOrEqual(body.ttftMs);
    });
  });

  it('logs model, time to first token, total time and output tokens', async () => {
    const lines: string[] = [];
    const fake: typeof fetch = async () => okStream();
    await withServer(
      { apiKey: 'k', fetchImpl: fake, log: (line) => lines.push(line) },
      async (base) => {
        await post(base, { prompt: 'p' });
      },
    );
    expect(lines).toHaveLength(1);
    const logged = JSON.parse(lines[0]);
    expect(logged.model).toBe('auto-2026-12');
    expect(typeof logged.ttftMs).toBe('number');
    expect(typeof logged.totalMs).toBe('number');
    expect(logged.outputTokens).toBe(7);
  });

  it('answers 400 without a prompt', async () => {
    await withServer({ apiKey: 'k', log: () => {} }, async (base) => {
      const res = await post(base, {});
      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/prompt/);
    });
  });

  it('answers 500 when the key is missing', async () => {
    vi.stubEnv('FIREWORKS_API_KEY', '');
    await withServer({ log: () => {} }, async (base) => {
      const res = await post(base, { prompt: 'p' });
      expect(res.status).toBe(500);
      expect((await res.json()).error).toMatch(/FIREWORKS_API_KEY/);
    });
  });

  it('lets FIREWORKS_MODEL override auto', async () => {
    vi.stubEnv('FIREWORKS_MODEL', 'glm-5p3-flash');
    let sent: { model?: string } = {};
    const fake: typeof fetch = async (_input, init) => {
      sent = JSON.parse(String(init?.body));
      return okStream();
    };
    await withServer({ apiKey: 'k', fetchImpl: fake, log: () => {} }, async (base) => {
      await post(base, { prompt: 'p' });
    });
    expect(sent.model).toBe('glm-5p3-flash');
  });

  it('forwards reasoning_effort and max_tokens to Fireworks', async () => {
    let sent: Record<string, unknown> = {};
    const fake: typeof fetch = async (_input, init) => {
      sent = JSON.parse(String(init?.body));
      return okStream();
    };
    await withServer({ apiKey: 'k', fetchImpl: fake, log: () => {} }, async (base) => {
      const res = await fetch(base + '/plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: 'p', reasoning_effort: 'none', max_tokens: 120 }),
      });
      expect(res.status).toBe(200);
    });
    expect(sent.reasoning_effort).toBe('none');
    expect(sent.max_tokens).toBe(120);
  });

  it('reports reasoning and content tokens separately', async () => {
    const fake: typeof fetch = async () =>
      sse([
        'data: {"model":"m","choices":[{"delta":{"content":"Hi"}}]}\n\n',
        'data: {"choices":[{"delta":{}}],"usage":{"completion_tokens":10,"completion_tokens_details":{"reasoning_tokens":4}}}\n\n',
        'data: [DONE]\n\n',
      ]);
    const lines: string[] = [];
    await withServer({ apiKey: 'k', fetchImpl: fake, log: (line) => lines.push(line) }, async (base) => {
      const body = await (await post(base, { prompt: 'p' })).json();
      expect(body.reasoningTokens).toBe(4);
      expect(body.contentTokens).toBe(6);
    });
    const logged = JSON.parse(lines[0]);
    expect(logged.reasoningTokens).toBe(4);
    expect(logged.contentTokens).toBe(6);
  });

  it('returns 400 when Fireworks rejects the request with 400', async () => {
    const fake: typeof fetch = async () =>
      new Response('bad reasoning effort', { status: 400, statusText: 'Bad Request' });
    await withServer({ apiKey: 'k', fetchImpl: fake, log: () => {} }, async (base) => {
      const res = await post(base, { prompt: 'p' });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toContain('bad reasoning effort');
    });
  });

  it('aborts the upstream call when the signal fires', async () => {
    const fake = ((_input: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted upstream')));
      })) as unknown as typeof fetch;
    const controller = new AbortController();
    const pending = plan({
      prompt: 'p',
      apiKey: 'k',
      fetchImpl: fake,
      now: () => 0,
      signal: controller.signal,
    });
    controller.abort();
    await expect(pending).rejects.toThrow(/aborted upstream/);
  });

  it('answers 502 with the upstream error text', async () => {
    const fake: typeof fetch = async () =>
      new Response('boom', { status: 500, statusText: 'Server Error' });
    await withServer({ apiKey: 'k', fetchImpl: fake, log: () => {} }, async (base) => {
      const res = await post(base, { prompt: 'p' });
      expect(res.status).toBe(502);
      const body = await res.json();
      expect(body.error).toContain('500');
      expect(body.error).toContain('boom');
    });
  });
});

describe('POST /transcribe', () => {
  it('forwards the audio window to the Fireworks transcription endpoint', async () => {
    vi.stubEnv('FIREWORKS_API_KEY', 'asr-key');
    let seenUrl = '';
    let seenModel: unknown = null;
    const fake = (async (input: unknown, init?: RequestInit) => {
      seenUrl = String(input);
      seenModel = (init?.body as FormData).get('model');
      return new Response(JSON.stringify({ text: 'hello world' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;
    const client = fetch;
    vi.stubGlobal('fetch', fake);

    await withServer({ log: () => {} }, async (base) => {
      const res = await client(base + '/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'audio/wav' },
        body: new Uint8Array(320),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ text: 'hello world' });
    });

    expect(seenUrl).toBe('https://api.fireworks.ai/inference/v1/audio/transcriptions');
    expect(seenModel).toBe('whisper-v3');
  });

  it('answers 500 without a key', async () => {
    vi.stubEnv('FIREWORKS_API_KEY', '');
    const client = fetch;
    await withServer({ log: () => {} }, async (base) => {
      const res = await client(base + '/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'audio/wav' },
        body: new Uint8Array(320),
      });
      expect(res.status).toBe(500);
    });
  });
});

describe('GET /config', () => {
  it('defaults to the chrome speech source', async () => {
    vi.stubEnv('SPEECH_SOURCE', '');
    await withServer({ log: () => {} }, async (base) => {
      const res = await fetch(base + '/config');
      expect(await res.json()).toEqual({ speechSource: 'chrome', speechLang: 'en-US' });
    });
  });

  it('reports local when configured', async () => {
    vi.stubEnv('SPEECH_SOURCE', 'local');
    await withServer({ log: () => {} }, async (base) => {
      const res = await fetch(base + '/config');
      expect(await res.json()).toEqual({ speechSource: 'local', speechLang: 'en-US' });
    });
  });

  it('reports whisper when configured', async () => {
    vi.stubEnv('SPEECH_SOURCE', 'whisper');
    await withServer({ log: () => {} }, async (base) => {
      const res = await fetch(base + '/config');
      expect(await res.json()).toEqual({ speechSource: 'whisper', speechLang: 'en-US' });
    });
  });

  it('keeps SPEECH_LANG as an override', async () => {
    vi.stubEnv('SPEECH_LANG', 'en-GB');
    await withServer({ log: () => {} }, async (base) => {
      const res = await fetch(base + '/config');
      expect(await res.json()).toEqual({ speechSource: 'chrome', speechLang: 'en-GB' });
    });
  });
});
