// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/check-deps.ts — exits 1 and lists every violation (FR-8, FR-A1, FR-A2, FR-A5),
// then those of the Python tree: network imports (FR-LANG37) and test-class bases (FR-LANG15).
import { readFileSync } from 'node:fs'
import { checkGraph, parseGraph, scanWorkspace } from './lib/deps.ts'
import { scanPythonSources } from './lib/deps-python.ts'

const graph = parseGraph(JSON.parse(readFileSync('dependency-graph.json', 'utf8')))
const { packages, examples } = await scanWorkspace('.')
const violations = checkGraph(graph, packages, examples)
const python = await scanPythonSources('.')

for (const { package: name, reason } of violations) console.error(`deps: ${name}: ${reason}`)
for (const { path, reason } of python) console.error(`deps: ${path}: ${reason}`)
console.log(
  `deps: ${packages.length} package(s) and ${examples.length} example file(s) checked, ${violations.length} violation(s)`,
)
console.log(`deps: Python tree checked, ${python.length} violation(s)`)
process.exitCode = violations.length === 0 && python.length === 0 ? 0 : 1
