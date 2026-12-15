import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import config from '../vite.config';

const serverSource = readFileSync(
  fileURLToPath(new URL('../server/index.ts', import.meta.url)),
  'utf8',
);

function serverRoutes(): string[] {
  const routes = new Set<string>();
  for (const match of serverSource.matchAll(/app\.(?:get|post|put|delete|use)\('([^']+)'/g)) {
    routes.add(match[1]);
  }
  return [...routes];
}

describe('vite proxy', () => {
  it('finds the server routes it is checking', () => {
    expect(serverRoutes()).toEqual(expect.arrayContaining(['/plan', '/transcribe']));
  });

  it('proxies every server route', () => {
    const proxy = Object.keys(config.server?.proxy ?? {});
    for (const route of serverRoutes()) {
      expect(proxy, 'missing proxy for ' + route).toContain(route);
    }
  });
});
