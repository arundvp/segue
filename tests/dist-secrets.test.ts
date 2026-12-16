import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const distDir = fileURLToPath(new URL('../dist', import.meta.url));

function builtFiles(dir: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) files.push(...builtFiles(full));
    else files.push(full);
  }
  return files;
}

describe('built front-end secrets', () => {
  it('scans dist/ and contains no Fireworks key prefix', () => {
    expect(existsSync(distDir), 'dist/ is missing; run npm run build first').toBe(true);
    const files = builtFiles(distDir);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      expect(content.includes('fw_'), 'found fw_ in ' + file).toBe(false);
    }
  });
});
