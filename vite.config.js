import { defineConfig } from 'vite';
import { iconPlugin } from './scripts/lib/iconFiles.mjs';

export default defineConfig({
  base: './',
  plugins: [iconPlugin()],
  build: {
    target: 'es2022',
    outDir: 'dist',
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 900,
    // three.js in a chunk of its own: the game's code changes every stage, the renderer does not (Stage 3)
    rolldownOptions: { output: { codeSplitting: { groups: [{ name: 'three', test: /node_modules[\\/]three[\\/]/ }] } } },
  },
});
