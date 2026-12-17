import { defineConfig } from 'vitest/config';

export default defineConfig({ test: { environment: 'jsdom', isolate: false, fsModuleCache: true, include: ['test/**/*.test.ts'] } });
