import { encodeWav, mergeTranscript } from './wav.ts';
import { apiFetch } from '../api.ts';

export interface WhisperHandlers {
  onWords(words: string[]): void;
  onError?(message: string): void;
}

export interface WhisperDeps {
  fetchImpl?: typeof fetch;
  url?: string;
}

export interface Whisper {
  stop(): void;
}

const WINDOW_SECONDS = 6;
const STEP_MS = 1200;
const MAX_SECONDS = 12;
const MIN_SECONDS = 0.8;

export async function startWhisper(
  handlers: WhisperHandlers,
  deps: WhisperDeps = {},
): Promise<Whisper> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const context = new AudioContext();
  await context.resume();
  const source = context.createMediaStreamSource(stream);
  const processor = context.createScriptProcessor(4096, 1, 1);
  const sampleRate = context.sampleRate;
  const maxSamples = MAX_SECONDS * sampleRate;
  let samples = new Float32Array(0);
  let committed: string[] = [];
  let busy = false;
  let stopped = false;

  processor.onaudioprocess = (event) => {
    const chunk = event.inputBuffer.getChannelData(0);
    const merged = new Float32Array(samples.length + chunk.length);
    merged.set(samples);
    merged.set(chunk, samples.length);
    samples = merged.length > maxSamples ? merged.slice(merged.length - maxSamples) : merged;
  };
  source.connect(processor);
  processor.connect(context.destination);

  const timer = window.setInterval(() => {
    if (busy || stopped) {
      return;
    }
    const windowSamples = Math.min(samples.length, WINDOW_SECONDS * sampleRate);
    if (windowSamples < MIN_SECONDS * sampleRate) {
      return;
    }
    busy = true;
    void (async () => {
      try {
        const wav = encodeWav(samples.slice(samples.length - windowSamples), sampleRate);
        const response = await (deps.fetchImpl ?? apiFetch)(deps.url ?? '/transcribe', {
          method: 'POST',
          headers: { 'Content-Type': 'audio/wav' },
          body: wav as unknown as BodyInit,
        });
        if (!response.ok) {
          handlers.onError?.('transcribe ' + response.status);
          return;
        }
        const data = (await response.json()) as { text?: string };
        const heard = (data.text ?? '').split(/\s+/).filter(Boolean);
        if (heard.length === 0) {
          return;
        }
        const fresh = mergeTranscript(committed, heard);
        committed = [...committed, ...fresh].slice(-200);
        if (fresh.length > 0) {
          handlers.onWords(fresh);
        }
      } catch (error) {
        handlers.onError?.(error instanceof Error ? error.message : String(error));
      } finally {
        busy = false;
      }
    })();
  }, STEP_MS);

  return {
    stop(): void {
      stopped = true;
      window.clearInterval(timer);
      processor.disconnect();
      source.disconnect();
      for (const track of stream.getTracks()) {
        track.stop();
      }
      void context.close();
    },
  };
}
