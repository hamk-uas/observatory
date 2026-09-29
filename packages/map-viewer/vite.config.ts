import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  plugins: [vue()],
  build: {
    emptyOutDir: false,
    lib: { entry: 'src/index.ts', formats: ['es'], fileName: 'map-viewer', cssFileName: 'map-viewer' },
    rolldownOptions: { external: /^(vue(?:\/|$)|@observatory\/|@lucide\/|ol(?:\/|$)|proj4$)/ },
  },
  worker: { format: 'es' },
});