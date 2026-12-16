import { createHash } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { safeCodeEqual } from './access.ts';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export interface TranscriptUpdate {
  text: string;
  final: boolean;
}

export interface RelayOptions {
  asrUrl?: string;
  accessCode?: string;
}

export function normalizeTranscript(raw: string, current: string): TranscriptUpdate | null {
  try {
    const data = JSON.parse(raw) as Record<string, unknown>;
    const final = Boolean(data.final ?? data.is_final);
    if (typeof data.delta === 'string') return { text: current + data.delta, final };
    if (typeof data.text === 'string') return { text: data.text, final };
    if (typeof data.transcript === 'string') return { text: data.transcript, final };
    return null;
  } catch {
    return null;
  }
}

function encodeFrame(opcode: number, payload: Buffer): Buffer {
  const length = payload.length;
  let header: Buffer;
  if (length < 126) {
    header = Buffer.from([0x80 | opcode, length]);
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
}

function textFrame(text: string): Buffer {
  return encodeFrame(0x1, Buffer.from(text));
}

interface Frame {
  opcode: number;
  payload: Buffer;
}

function readFrames(buffer: Buffer): { frames: Frame[]; rest: Buffer } {
  const frames: Frame[] = [];
  let offset = 0;
  while (buffer.length - offset >= 2) {
    const first = buffer[offset];
    const second = buffer[offset + 1];
    const opcode = first & 0x0f;
    const masked = (second & 0x80) !== 0;
    let length = second & 0x7f;
    let cursor = offset + 2;
    if (length === 126) {
      if (buffer.length < cursor + 2) break;
      length = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (length === 127) {
      if (buffer.length < cursor + 8) break;
      length = Number(buffer.readBigUInt64BE(cursor));
      cursor += 8;
    }
    const maskLength = masked ? 4 : 0;
    if (buffer.length < cursor + maskLength + length) break;
    const mask = masked ? buffer.subarray(cursor, cursor + 4) : null;
    cursor += maskLength;
    const payload = Buffer.from(buffer.subarray(cursor, cursor + length));
    if (mask) {
      for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4];
    }
    frames.push({ opcode, payload });
    offset = cursor + length;
  }
  return { frames, rest: buffer.subarray(offset) };
}

function sendJson(socket: Duplex, value: unknown): void {
  if (socket.destroyed) return;
  socket.write(textFrame(JSON.stringify(value)));
}

export function attachTranscribeSocket(server: Server, options: RelayOptions = {}): void {
  server.on('upgrade', (request: IncomingMessage, socket: Duplex) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname !== '/ws/transcribe') {
      socket.destroy();
      return;
    }
    const accessCode = options.accessCode ?? process.env.ACCESS_CODE ?? '';
    if (accessCode) {
      const header = request.headers['x-access-code'];
      const provided = (typeof header === 'string' ? header : '') || url.searchParams.get('access_code') || '';
      if (!safeCodeEqual(accessCode, provided)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
    }
    const key = request.headers['sec-websocket-key'];
    if (typeof key !== 'string') {
      socket.destroy();
      return;
    }
    const accept = createHash('sha1').update(key + GUID).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
        'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n',
    );

    const asrUrl = options.asrUrl ?? process.env.LOCAL_ASR_URL;
    let current = '';
    let upstream: WebSocket | null = null;
    const pending: Buffer[] = [];
    let closed = false;

    const close = (): void => {
      if (closed) return;
      closed = true;
      try { upstream?.close(); } catch { /* ignore */ }
      if (!socket.destroyed) socket.end();
    };

    if (!asrUrl) {
      sendJson(socket, { type: 'error', message: 'LOCAL_ASR_URL is not set on the server' });
      close();
      return;
    }

    upstream = new WebSocket(asrUrl);
    upstream.binaryType = 'arraybuffer';
    upstream.onopen = () => {
      for (const chunk of pending.splice(0)) upstream?.send(chunk as unknown as ArrayBuffer);
    };
    upstream.onmessage = (event) => {
      const raw = typeof event.data === 'string' ? event.data : '';
      const update = normalizeTranscript(raw, current);
      if (!update) return;
      current = update.text;
      sendJson(socket, { type: 'transcript', text: current, final: update.final });
    };
    upstream.onerror = () => sendJson(socket, { type: 'error', message: 'realtime ASR connection failed' });
    upstream.onclose = () => close();

    let buffer: Buffer = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const parsed = readFrames(buffer);
      buffer = parsed.rest;
      for (const frame of parsed.frames) {
        if (frame.opcode === 0x2) {
          if (upstream?.readyState === 1) upstream.send(frame.payload as unknown as ArrayBuffer);
          else pending.push(Buffer.from(frame.payload));
        } else if (frame.opcode === 0x8) {
          close();
        } else if (frame.opcode === 0x9) {
          if (!socket.destroyed) socket.write(encodeFrame(0xa, frame.payload));
        }
      }
    });
    socket.on('close', close);
    socket.on('error', close);
  });
}
