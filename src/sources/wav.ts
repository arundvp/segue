export function encodeWav(samples: Float32Array, sampleRate: number): Uint8Array {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const write = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i += 1) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };
  write(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  write(8, 'WAVE');
  write(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
    offset += 2;
  }
  return new Uint8Array(buffer);
}

const normalize = (word: string): string => word.toLowerCase().replace(/[^a-z0-9']/g, '');

export function mergeTranscript(committed: string[], heard: string[]): string[] {
  const max = Math.min(committed.length, heard.length);
  for (let k = max; k > 0; k -= 1) {
    let match = true;
    for (let i = 0; i < k; i += 1) {
      if (normalize(committed[committed.length - k + i]) !== normalize(heard[i])) {
        match = false;
        break;
      }
    }
    if (match) {
      return heard.slice(k);
    }
  }
  return heard;
}
