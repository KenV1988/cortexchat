import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Git and program tests start real processes. On Windows, with every package's suite running in
    // parallel, one took 5.8 s against vitest's 5 s default (1.1 s alone, measured); no assertion depends on time.
    testTimeout: 20_000,
  },
});
