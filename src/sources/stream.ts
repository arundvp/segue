import { getAccessCode } from '../api.ts';

export interface StreamHandlers {
  onWords(words: string[]): void;
  onError?(message: string): void;
}

export interface Stream {
  stop(): void;
}

export function downsampleToInt16(
  samples: Float32Array,
  inputRate: number,
  targetRate = 16000,
): Int16Array {
  if (inputRate === targetRate) {
    const out = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i += 1) out[i] = Math.max(-1, Math.min(1, samples[i])) * 0x7fff;
    return out;
  }
  const ratio = inputRate / targetRate;
  const length = Math.floor(samples.length / ratio);
  const out = new Int16Array(length);
  for (let i = 0; i < length; i += 1) {
    const start = Math.floor(i * ratio);
    const end = Math.min(samples.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j += 1) sum += samples[j];
    const value = end > start ? sum / (end - start) : 0;
    out[i] = Math.max(-1, Math.min(1, value)) * 0x7fff;
  }
  return out;
}

export async function startStream(
  handlers: StreamHandlers,
  url = '/ws/transcribe',
): Promise<Stream> {
  const scheme = location.protocol === 'https:' ? 'wss://' : 'ws://';
  const code = getAccessCode();
  const suffix = code ? (url.includes('?') ? '&' : '?') + 'access_code=' + encodeURIComponent(code) : '';
  const socket = new WebSocket(scheme + location.host + url + suffix);
  socket.binaryType = 'arraybuffer';
  let emitted = 0;

  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error('WebSocket connection failed'));
  });

  socket.onmessage = (event) => {
    try {
      const message = JSON.parse(String(event.data)) as { type?: string; text?: string; message?: string };
      if (message.type === 'error') {
        handlers.onError?.(message.message ?? 'stream error');
        return;
      }
      if (typeof message.text !== 'string') return;
      const words = message.text.split(/\s+/).filter(Boolean);
      if (words.length <= emitted) return;
      const fresh = words.slice(emitted);
      emitted = words.length;
      handlers.onWords(fresh);
    } catch {
      handlers.onError?.('invalid transcript message');
    }
  };

  const media = await navigator.mediaDevices.getUserMedia({ audio: true });
  const context = new AudioContext();
  await context.resume();
  const source = context.createMediaStreamSource(media);
  const processor = context.createScriptProcessor(4096, 1, 1);
  processor.onaudioprocess = (event) => {
    if (socket.readyState !== WebSocket.OPEN) return;
    const pcm = downsampleToInt16(event.inputBuffer.getChannelData(0), context.sampleRate);
    socket.send(pcm.buffer as ArrayBuffer);
  };
  source.connect(processor);
  processor.connect(context.destination);

  return {
    stop(): void {
      processor.disconnect();
      source.disconnect();
      for (const track of media.getTracks()) track.stop();
      void context.close();
      socket.close();
    },
  };
}
