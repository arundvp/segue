import { defineConfig } from 'vitest/config';

const target = 'http://127.0.0.1:8787';

export default defineConfig({
  server: {
    proxy: {
      '/plan': target,
      '/config': target,
      '/healthz': target,
      '/transcribe': target,
      '/ws': { target: 'ws://127.0.0.1:8787', ws: true },
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
