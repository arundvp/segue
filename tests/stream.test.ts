import { describe, expect, it } from 'vitest';
import { downsampleToInt16 } from '../src/sources/stream';

describe('downsampleToInt16', () => {
  it('converts 48 kHz float samples to 16 kHz 16-bit PCM', () => {
    const input = new Float32Array(48000).fill(0.5);
    const output = downsampleToInt16(input, 48000);
    expect(output.length).toBe(16000);
    expect(output[0]).toBe(16383);
  });

  it('clips values outside the float range', () => {
    const output = downsampleToInt16(new Float32Array([2, -2, 0]), 16000);
    expect(Array.from(output)).toEqual([32767, -32767, 0]);
  });
});
