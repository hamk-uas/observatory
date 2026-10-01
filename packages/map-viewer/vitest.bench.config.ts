import { defineConfig } from 'vitest/config';

// Network benchmarks against the live Azure store; kept out of the regular test run.
export default defineConfig({
  test: { environment: 'node', include: ['bench/**/*.perf.ts'], fileParallelism: false, testTimeout: 600_000 },
});
