import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // The first test in a file also loads the server modules and opens a migrated database: on Windows,
    // with the whole suite running in parallel, that alone took over the 5 s default (3.7-7 s measured).
    testTimeout: 20_000,
    setupFiles: ['./lib/server/__tests__/setup.ts'],
  },
  resolve: {
    alias: {
      'server-only': path.resolve(__dirname, './lib/server/__tests__/server-only-stub.ts'),
    },
  },
});
