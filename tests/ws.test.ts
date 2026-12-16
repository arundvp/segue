import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { createApp } from '../server/index';
import { attachTranscribeSocket, normalizeTranscript } from '../server/ws';

let server: Server | null = null;

afterEach(async () => {
  if (server) {
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = null;
  }
});

describe('normalizeTranscript', () => {
  it('handles cumulative text, delta and transcript fields', () => {
    expect(normalizeTranscript('{"text":"hello"}', '')).toEqual({ text: 'hello', final: false });
    expect(normalizeTranscript('{"delta":" world","final":true}', 'hello')).toEqual({ text: 'hello world', final: true });
    expect(normalizeTranscript('{"transcript":"hi","is_final":true}', '')).toEqual({ text: 'hi', final: true });
  });

  it('returns null for non-JSON or unknown payloads', () => {
    expect(normalizeTranscript('not json', '')).toBeNull();
    expect(normalizeTranscript('{"other":1}', '')).toBeNull();
  });
});

describe('transcribe websocket', () => {
  it('reports a missing upstream URL to the browser', async () => {
    server = createServer(createApp());
    attachTranscribeSocket(server, { asrUrl: '' });
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const message = await new Promise<string>((resolve, reject) => {
      const socket = new WebSocket('ws://127.0.0.1:' + port + '/ws/transcribe');
      socket.onmessage = (event) => resolve(String(event.data));
      socket.onerror = () => reject(new Error('ws failed'));
    });
    expect(JSON.parse(message)).toEqual({
      type: 'error',
      message: 'LOCAL_ASR_URL is not set on the server',
    });
  });
});
