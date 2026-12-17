import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const html = readFileSync(fileURLToPath(new URL('../index.html', import.meta.url)), 'utf8');

describe('live banner layout', () => {
  it('places the error banner above the top bar in normal flow instead of covering the script', () => {
    expect(html).toContain('body.live-active { display: flex; flex-direction: column;');
    expect(html).toMatch(/body\.live-active #error \{[^}]*position: static;/);
    expect(html).not.toMatch(/body\.live-active #error \{[^}]*position: fixed/);
    expect(html).toMatch(/#live-screen:not\(\[hidden\]\) \{[^}]*flex: 1 1 auto;/);
  });
});
