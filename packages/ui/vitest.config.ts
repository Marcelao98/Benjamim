import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    environment: 'jsdom',
    css: { modules: { classNameStrategy: 'non-scoped' } },
  },
});
