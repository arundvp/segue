import { describe, expect, it } from 'vitest';
import { microphoneErrorMessage } from '../src/ui-setup';

describe('microphoneErrorMessage', () => {
  it('explains how to unblock the microphone for permission errors', () => {
    const expected = 'Microphone blocked. Click the icon left of the address bar, allow the microphone, then reload.';
    expect(microphoneErrorMessage({ name: 'NotAllowedError' })).toBe(expected);
    expect(microphoneErrorMessage({ name: 'SecurityError' })).toBe(expected);
  });

  it('explains what to do for missing or busy microphones', () => {
    expect(microphoneErrorMessage({ name: 'NotFoundError' })).toBe('No microphone found. Plug one in, then reload.');
    expect(microphoneErrorMessage({ name: 'NotReadableError' }))
      .toBe('Microphone is in use by another app. Close it, then reload.');
  });

  it('falls back to the desktop Chrome message for anything else', () => {
    const expected = 'Microphone unavailable. Use desktop Chrome.';
    expect(microphoneErrorMessage({ name: 'AbortError' })).toBe(expected);
    expect(microphoneErrorMessage(new Error('unknown'))).toBe(expected);
    expect(microphoneErrorMessage(null)).toBe(expected);
    expect(microphoneErrorMessage(undefined)).toBe(expected);
  });
});
