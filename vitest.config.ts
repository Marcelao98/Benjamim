import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const src = (path: string) => fileURLToPath(new URL(`./packages/${path}`, import.meta.url));

export default defineConfig({
  // Tests run against sibling packages' sources, so they never depend on a prior build.
  resolve: {
    alias: [
      { find: /^@benjamim\/core\/protocol$/, replacement: src('core/src/protocol.ts') },
      { find: /^@benjamim\/core$/, replacement: src('core/src/index.ts') },
      { find: /^@benjamim\/adapter-acp$/, replacement: src('adapter-acp/src/index.ts') },
      { find: /^@benjamim\/ui$/, replacement: src('ui/src/index.ts') },
    ],
  },
  test: {
    passWithNoTests: true,
    projects: [
      {
        extends: true,
        test: { name: '@benjamim/core', include: ['packages/core/test/**/*.test.ts'] },
      },
      {
        extends: true,
        test: {
          name: '@benjamim/adapter-acp',
          include: ['packages/adapter-acp/test/**/*.test.ts'],
        },
      },
      {
        extends: true,
        test: { name: '@benjamim/server', include: ['packages/server/test/**/*.test.ts'] },
      },
      {
        extends: true,
        test: {
          name: '@benjamim/ui',
          include: ['packages/ui/test/**/*.test.{ts,tsx}'],
          environment: 'jsdom',
          css: { modules: { classNameStrategy: 'non-scoped' } },
        },
      },
    ],
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**'],
    },
  },
});
