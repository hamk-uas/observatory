import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { comlink } from 'vite-plugin-comlink';

// GitHub Pages serves the project site under /observatory/; dev stays at the root.
export default defineConfig(({ command }) => ({
  base: command === 'build' ? '/observatory/' : '/',
  plugins: [comlink(), vue()],
  worker: {
    plugins: () => [comlink()],
  },
}));
