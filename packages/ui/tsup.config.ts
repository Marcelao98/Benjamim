import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  dts: true,
  sourcemap: true,
  clean: true,
  external: ['react', 'react-dom', 'react/jsx-runtime'],
  // All CSS in this package is a CSS module: esbuild scopes the class names
  // (local-css) and the stylesheet ships as dist/index.css (`@benjamim/ui/styles.css`).
  loader: { '.css': 'local-css' },
});
