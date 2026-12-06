// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/check-deps.ts — exits 1 and lists every violation (FR-8, FR-A1, FR-A2, FR-A5),
// then those of the Python tree: network imports (FR-LANG37), test-class bases (FR-LANG15) and the
// distributions' edges and dependencies (FR-LANG7), and those of the Rust tree: std::net
// (FR-LANG37) and the crates' edges and dependencies (FR-LANG19).
import { readFileSync } from 'node:fs'
import { checkGraph, parseGraph, scanWorkspace } from './lib/deps.ts'
import { parsePythonGraph, scanPythonGraph, scanPythonSources } from './lib/deps-python.ts'
import { parseRustGraph, scanRust } from './lib/deps-rust.ts'
import { referenceLayout } from './lib/layout.ts'

const graphJson: unknown = JSON.parse(readFileSync('dependency-graph.json', 'utf8'))
const graph = parseGraph(graphJson)
const { packages, examples } = await scanWorkspace(referenceLayout(process.cwd()))
const violations = checkGraph(graph, packages, examples)
const python = [
  ...(await scanPythonSources('.')),
  ...(await scanPythonGraph('.', parsePythonGraph(graphJson))),
]
const rust = await scanRust('.', parseRustGraph(graphJson))

for (const { package: name, reason } of violations) console.error(`deps: ${name}: ${reason}`)
for (const { path, reason } of [...python, ...rust]) console.error(`deps: ${path}: ${reason}`)
console.log(
  `deps: ${packages.length} package(s) and ${examples.length} example file(s) checked, ${violations.length} violation(s)`,
)
console.log(`deps: Python tree checked, ${python.length} violation(s)`)
console.log(`deps: Rust tree checked, ${rust.length} violation(s)`)
process.exitCode = violations.length === 0 && python.length === 0 && rust.length === 0 ? 0 : 1
