import express from 'express';
import { transcribeRouter } from './transcribe.ts';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:http';
import { attachTranscribeSocket } from './ws.ts';

const MODEL = 'auto';
const BASE_URL = 'https://api.fireworks.ai/inference/v1';

export interface PlanResult {
  text: string;
  model: string;
  ttftMs: number;
  totalMs: number;
  outputTokens: number;
}

export interface AppOptions {
  apiKey?: string;
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
  now?: () => number;
}

interface PlanArgs {
  prompt: string;
  apiKey: string;
  fetchImpl: typeof fetch;
  now: () => number;
  signal?: AbortSignal;
}

interface StreamChunk {
  model?: string;
  choices?: Array<{ delta?: { content?: string } }>;
  usage?: { completion_tokens?: number };
}

export async function plan(args: PlanArgs): Promise<PlanResult> {
  const started = args.now();
  const response = await args.fetchImpl(BASE_URL + '/chat/completions', {
    signal: args.signal,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + args.apiKey,
    },
    body: JSON.stringify({
      model: process.env.FIREWORKS_MODEL || MODEL,
      stream: true,
      stream_options: { include_usage: true },
      messages: [{ role: 'user', content: args.prompt }],
    }),
  });

  if (!response.ok || !response.body) {
    const detail = await response.text().catch(() => '');
    const suffix = detail ? ': ' + detail : '';
    throw new Error(
      'Model API ' + response.status + ' ' + response.statusText + suffix,
    );
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  let model = '';
  let ttftMs = 0;
  let outputTokens = 0;

  const consume = (line: string): void => {
    if (!line.startsWith('data:')) {
      return;
    }
    const data = line.slice(5).trim();
    if (data === '' || data === '[DONE]') {
      return;
    }
    const chunk = JSON.parse(data) as StreamChunk;
    if (chunk.model && !model) {
      model = chunk.model;
    }
    const delta = chunk.choices?.[0]?.delta?.content;
    if (delta) {
      if (ttftMs === 0) {
        ttftMs = args.now() - started;
      }
      text += delta;
    }
    if (chunk.usage?.completion_tokens) {
      outputTokens = chunk.usage.completion_tokens;
    }
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    let newline = buffer.indexOf('\n');
    while (newline >= 0) {
      consume(buffer.slice(0, newline).trim());
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf('\n');
    }
  }
  if (buffer.trim() !== '') {
    consume(buffer.trim());
  }

  return {
    text: text.trim(),
    model: model || MODEL,
    ttftMs: Math.round(ttftMs),
    totalMs: Math.round(args.now() - started),
    outputTokens,
  };
}

export function createApp(options: AppOptions = {}) {
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/transcribe', transcribeRouter());

  app.get('/config', (_request, response) => {
    response.json({
      speechSource: process.env.SPEECH_SOURCE === 'whisper' ? 'whisper' : process.env.SPEECH_SOURCE === 'local' ? 'local' : 'chrome',
      speechLang: process.env.SPEECH_LANG || 'en-IN',
    });
  });

  app.post('/plan', async (request, response) => {
    const prompt = (request.body as { prompt?: unknown } | undefined)?.prompt;
    if (typeof prompt !== 'string' || prompt.trim() === '') {
      response
        .status(400)
        .json({ error: 'Body must be JSON with a non-empty "prompt" string' });
      return;
    }

    const apiKey = options.apiKey ?? process.env.FIREWORKS_API_KEY;
    if (!apiKey) {
      response.status(500).json({ error: 'FIREWORKS_API_KEY is not set on the server' });
      return;
    }

    const controller = new AbortController();
    response.on('close', () => {
      if (!response.writableEnded) controller.abort();
    });
    try {
      const result = await plan({
        prompt,
        apiKey,
        fetchImpl: options.fetchImpl ?? fetch,
        now: options.now ?? (() => performance.now()),
        signal: controller.signal,
      });
      const log = options.log ?? ((line: string) => console.log(line));
      log(
        JSON.stringify({
          model: result.model,
          ttftMs: result.ttftMs,
          totalMs: result.totalMs,
          outputTokens: result.outputTokens,
        }),
      );
      response.json(result);
    } catch (error) {
      if (controller.signal.aborted) {
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      response.status(502).json({ error: message });
    }
  });

  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 8787);
  const server = createServer(createApp());
  attachTranscribeSocket(server);
  server.listen(port, '127.0.0.1', () => {
    console.log('segue server on http://localhost:' + port);
  });
}
