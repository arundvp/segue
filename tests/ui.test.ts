import { describe, expect, it } from 'vitest';
import { formatClock, parsePoints } from '../src/ui';

describe('formatClock', () => {
  it('renders minutes and seconds with leading zeros', () => {
    expect(formatClock(0)).toBe('00:00');
    expect(formatClock(59)).toBe('00:59');
    expect(formatClock(300)).toBe('05:00');
    expect(formatClock(3599)).toBe('59:59');
  });

  it('never goes below zero', () => {
    expect(formatClock(-5)).toBe('00:00');
  });
});

describe('parsePoints', () => {
  it('numbers points and flags must-say lines', () => {
    expect(parsePoints('Open with the number\n* What we cut\n\nThe ask')).toEqual([
      { id: 'p1', text: 'Open with the number', must: false },
      { id: 'p2', text: 'What we cut', must: true },
      { id: 'p3', text: 'The ask', must: false },
    ]);
  });

  it('drops blank lines and stray asterisks', () => {
    expect(parsePoints('  \n*\n* real point \n')).toEqual([
      { id: 'p1', text: 'real point', must: true },
    ]);
  });
});
