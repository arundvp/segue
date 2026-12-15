import { Router, raw } from 'express';

const BASE_URL = 'https://api.fireworks.ai/inference/v1';

export function transcribeRouter(): Router {
  const router = Router();

  router.post('/', raw({ type: 'audio/wav', limit: '8mb' }), async (request, response) => {
    const apiKey = process.env.FIREWORKS_API_KEY;
    if (!apiKey) {
      response.status(500).json({ error: 'FIREWORKS_API_KEY is not set on the server' });
      return;
    }
    const model = process.env.FIREWORKS_ASR_MODEL || 'whisper-v3';
    const controller = new AbortController();
    response.on('close', () => {
      if (!response.writableEnded) {
        controller.abort();
      }
    });

    try {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(request.body as Buffer)], { type: 'audio/wav' }), 'window.wav');
      form.append('model', model);
      const upstream = await fetch(BASE_URL + '/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + apiKey },
        body: form,
        signal: controller.signal,
      });
      if (!upstream.ok) {
        const detail = await upstream.text().catch(() => '');
        response.status(502).json({ error: 'transcribe ' + upstream.status + ': ' + detail });
        return;
      }
      const data = (await upstream.json()) as { text?: string };
      response.json({ text: data.text ?? '' });
    } catch (error) {
      if (controller.signal.aborted) {
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      response.status(502).json({ error: message });
    }
  });

  return router;
}
