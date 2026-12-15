import { defineConfig } from 'vitest/config';

const target = 'http://127.0.0.1:8787';

export default defineConfig({
  server: {
    proxy: {
      '/plan': target,
      '/config': target,
      '/transcribe': target,
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
