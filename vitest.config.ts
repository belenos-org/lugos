// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Node 22 run of the same test files that `bun test` runs (ADR 0001, section 4).
// Vitest enforces the coverage thresholds, including branches, of the core and of the M2
// M3, M6 and M7 packages (NFR-1): over all of them together, and over each package on its own.
import { defineConfig } from 'vitest/config'

const COVERED = [
  'core',
  'tools',
  'rag',
  'hitl',
  'evals',
  'ag-ui',
  'a2ui',
  'elysia',
  'mcp',
  'otel',
  'a2a',
]
const THRESHOLDS = { lines: 90, branches: 85 }

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'examples/**/*.test.ts'],
    setupFiles: ['./test-setup.ts'],
    coverage: {
      provider: 'v8',
      include: COVERED.map((name) => `packages/${name}/src/**/*.ts`),
      reporter: ['text'],
      thresholds: {
        ...THRESHOLDS,
        ...Object.fromEntries(COVERED.map((name) => [`packages/${name}/src/**`, THRESHOLDS])),
      },
    },
  },
})
