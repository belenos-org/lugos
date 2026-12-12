// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Node 22 run of the same test files that `bun test` runs (ADR 0001, section 4).
// Vitest enforces the coverage thresholds, including branches, of the core and of the M2
// M3, M6 and M7 packages (NFR-1): over all of them together, and over each package on its own.
// `@lugos/*` resolves to the sources here, so the usage tests count toward that coverage (M10);
// Bun loads `dist/`, and the `pack` stage runs the usage tests against the archives.
import { defineConfig } from 'vitest/config'
import { sourceAliases } from './scripts/lib/aliases.ts'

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
  'models',
  'context',
  'governance',
  'stores',
]
const THRESHOLDS = { lines: 90, branches: 85 }

export default defineConfig({
  resolve: { alias: sourceAliases(import.meta.dirname) },
  test: {
    include: ['typescript/packages/*/test/**/*.test.ts', 'typescript/examples/**/*.test.ts'],
    setupFiles: ['./test-setup.ts'],
    coverage: {
      provider: 'v8',
      include: COVERED.map((name) => `typescript/packages/${name}/src/**/*.ts`),
      reporter: ['text'],
      thresholds: {
        ...THRESHOLDS,
        ...Object.fromEntries(
          COVERED.map((name) => [`typescript/packages/${name}/src/**`, THRESHOLDS]),
        ),
      },
    },
  },
})
