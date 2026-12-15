import { defineConfig } from 'vitest/config';

export default defineConfig({
  server: {
    proxy: {
      '/plan': 'http://127.0.0.1:8787',
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
