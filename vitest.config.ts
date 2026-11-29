// SPDX-License-Identifier: CECILL-C
// Node 22 run of the same test files that `bun test` runs (ADR 0001, section 4).
// Vitest enforces the core coverage thresholds, including branches.
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'examples/**/*.test.ts'],
    setupFiles: ['./test-setup.ts'],
    coverage: {
      provider: 'v8',
      include: ['packages/core/src/**/*.ts'],
      reporter: ['text'],
      thresholds: { lines: 90, branches: 85 },
    },
  },
})
