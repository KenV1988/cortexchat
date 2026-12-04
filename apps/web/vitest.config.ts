import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    setupFiles: ['./lib/server/__tests__/setup.ts'],
  },
  resolve: {
    alias: {
      'server-only': path.resolve(__dirname, './lib/server/__tests__/server-only-stub.ts'),
    },
  },
});
