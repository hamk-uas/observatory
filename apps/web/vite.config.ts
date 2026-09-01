import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { comlink } from 'vite-plugin-comlink';

// Relative base so assets resolve whether Pages serves at the domain root or a /repo/ subpath.
export default defineConfig({
  base: './',
  plugins: [comlink(), vue()],
  worker: {
    plugins: () => [comlink()],
  },
});
