import { describe, expect, it } from 'vitest';
import { encodeWav, mergeTranscript } from '../src/sources/wav';

describe('encodeWav', () => {
  it('writes a 16-bit mono header and payload', () => {
    const samples = new Float32Array([0, 0.5, -0.5]);
    const wav = encodeWav(samples, 16000);
    const view = new DataView(wav.buffer);
    expect(wav.length).toBe(44 + samples.length * 2);
    expect(String.fromCharCode(wav[0], wav[1], wav[2], wav[3])).toBe('RIFF');
    expect(String.fromCharCode(wav[8], wav[9], wav[10], wav[11])).toBe('WAVE');
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint32(40, true)).toBe(samples.length * 2);
  });
});

describe('mergeTranscript', () => {
  it('returns only the words past the overlap', () => {
    expect(mergeTranscript(['hello', 'there'], ['hello', 'there', 'friend'])).toEqual(['friend']);
  });

  it('ignores case and punctuation in the overlap', () => {
    expect(mergeTranscript(['Hello,'], ['hello', 'again'])).toEqual(['again']);
  });

  it('returns everything when there is no overlap', () => {
    expect(mergeTranscript(['alpha'], ['beta', 'gamma'])).toEqual(['beta', 'gamma']);
  });

  it('returns nothing for a repeated window', () => {
    expect(mergeTranscript(['a', 'b'], ['a', 'b'])).toEqual([]);
  });
});
