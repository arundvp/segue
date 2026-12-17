import express, { type RequestHandler } from 'express';
import { transcribeRouter } from './transcribe.ts';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createServer } from 'node:http';
import { attachTranscribeSocket } from './ws.ts';
import { requireAccessCode } from './access.ts';
import { CallLimiter } from './limits.ts';
import { listenHost, parseDailyCallCap, shouldEnableTranscribe, shouldEnableWs } from './runtime.ts';

const MODEL = 'auto';
const BASE_URL = 'https://api.fireworks.ai/inference/v1';

export interface PlanResult {
  text: string;
  model: string;
  ttftMs: number;
  totalMs: number;
  outputTokens: number;
  reasoningTokens: number;
  contentTokens: number;
}

export class ModelApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ModelApiError';
    this.status = status;
  }
}

export interface AppOptions {
  apiKey?: string;
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
  now?: () => number;
  accessCode?: string;
  dailyCallCap?: number;
  perMinute?: number;
  rateNow?: () => number;
  production?: boolean;
  enableTranscribe?: boolean;
  distDir?: string;
}

interface PlanArgs {
  prompt: string;
  apiKey: string;
  fetchImpl: typeof fetch;
  now: () => number;
  reasoningEffort?: string;
  maxTokens?: number;
  signal?: AbortSignal;
}

interface StreamChunk {
  model?: string;
  choices?: Array<{ delta?: { content?: string } }>;
  usage?: {
    completion_tokens?: number;
    reasoning_tokens?: number;
    completion_tokens_details?: { reasoning_tokens?: number };
  };
}

export async function plan(args: PlanArgs): Promise<PlanResult> {
  const started = args.now();
  const body: Record<string, unknown> = {
    model: process.env.FIREWORKS_MODEL || MODEL,
    stream: true,
    stream_options: { include_usage: true },
    messages: [{ role: 'user', content: args.prompt }],
  };
  if (args.reasoningEffort !== undefined) body.reasoning_effort = args.reasoningEffort;
  if (args.maxTokens !== undefined) body.max_tokens = args.maxTokens;
  const response = await args.fetchImpl(BASE_URL + '/chat/completions', {
    signal: args.signal,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + args.apiKey,
    },
    body: JSON.stringify(body),
  });

  if (!response.ok || !response.body) {
    const detail = await response.text().catch(() => '');
    const suffix = detail ? ': ' + detail : '';
    throw new ModelApiError(
      'Model API ' + response.status + ' ' + response.statusText + suffix,
      response.status,
    );
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  let model = '';
  let ttftMs = 0;
  let outputTokens = 0;
  let reasoningTokens = 0;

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
    if (typeof chunk.usage?.completion_tokens === 'number') {
      outputTokens = chunk.usage.completion_tokens;
    }
    const reasoning = chunk.usage?.completion_tokens_details?.reasoning_tokens ?? chunk.usage?.reasoning_tokens;
    if (typeof reasoning === 'number') reasoningTokens = reasoning;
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
    reasoningTokens,
    contentTokens: Math.max(0, outputTokens - reasoningTokens),
  };
}

export function createApp(options: AppOptions = {}) {
  const app = express();
  const production = options.production ?? process.env.NODE_ENV === 'production';
  if (production) app.set('trust proxy', 1);
  const accessCode = options.accessCode ?? process.env.ACCESS_CODE ?? '';
  const auth: RequestHandler = accessCode
    ? requireAccessCode(accessCode)
    : (_request, _response, next) => {
        next();
      };
  const limiter = new CallLimiter({
    perMinute: options.perMinute ?? 30,
    dailyCap: options.dailyCallCap ?? parseDailyCallCap(process.env.DAILY_CALL_CAP),
    now: options.rateNow,
  });
  const limit: RequestHandler = (request, response, next) => {
    const ip = request.ip ?? request.socket.remoteAddress ?? 'unknown';
    const result = limiter.check(ip);
    if (!result.ok) {
      response.status(429).json({ error: result.message });
      return;
    }
    next();
  };
  const distDir = options.distDir ?? fileURLToPath(new URL('../dist', import.meta.url));
  const transcribeEnabled = options.enableTranscribe ?? shouldEnableTranscribe(production);
  app.get('/healthz', (_request, response) => {
    response.status(200).json({ ok: true });
  });
  app.use(express.static(distDir));
  if (transcribeEnabled) {
    app.use('/transcribe', auth, limit, transcribeRouter());
  }

  app.get('/config', auth, (_request, response) => {
    response.json({
      speechSource: process.env.SPEECH_SOURCE === 'whisper' ? 'whisper' : process.env.SPEECH_SOURCE === 'local' ? 'local' : 'chrome',
      speechLang: process.env.SPEECH_LANG || 'en-IN',
    });
  });

  app.post('/plan', auth, express.json({ limit: '1mb' }), async (request, response) => {
    const body = request.body as {
      prompt?: unknown;
      reasoning_effort?: unknown;
      reasoningEffort?: unknown;
      max_tokens?: unknown;
      maxTokens?: unknown;
    } | undefined;
    const prompt = body?.prompt;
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
    const limited = limiter.check(request.ip ?? request.socket.remoteAddress ?? 'unknown');
    if (!limited.ok) {
      response.status(429).json({ error: limited.message });
      return;
    }

    const controller = new AbortController();
    response.on('close', () => {
      if (!response.writableEnded) controller.abort();
    });
    try {
      const reasoningRaw = body?.reasoning_effort ?? body?.reasoningEffort;
      const reasoningEffort = typeof reasoningRaw === 'string' ? reasoningRaw : undefined;
      const maxTokensRaw = body?.max_tokens ?? body?.maxTokens;
      const maxTokens = typeof maxTokensRaw === 'number' && Number.isFinite(maxTokensRaw) && maxTokensRaw > 0
        ? Math.floor(maxTokensRaw)
        : undefined;
      const result = await plan({
        prompt,
        apiKey,
        fetchImpl: options.fetchImpl ?? fetch,
        now: options.now ?? (() => performance.now()),
        reasoningEffort,
        maxTokens,
        signal: controller.signal,
      });
      const log = options.log ?? ((line: string) => console.log(line));
      log(
        JSON.stringify({
          model: result.model,
          ttftMs: result.ttftMs,
          totalMs: result.totalMs,
          outputTokens: result.outputTokens,
          reasoningTokens: result.reasoningTokens,
          contentTokens: result.contentTokens,
        }),
      );
      response.json(result);
    } catch (error) {
      if (controller.signal.aborted) {
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      response.status(error instanceof ModelApiError && error.status === 400 ? 400 : 502).json({ error: message });
    }
  });

  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const production = process.env.NODE_ENV === 'production';
  const port = Number(process.env.PORT ?? 8787);
  const server = createServer(createApp());
  if (shouldEnableWs(production)) {
    attachTranscribeSocket(server, { accessCode: process.env.ACCESS_CODE ?? '' });
  }
  server.listen(port, listenHost(production), () => {
    console.log('segue server on http://' + (production ? '0.0.0.0' : 'localhost') + ':' + port);
  });
}
