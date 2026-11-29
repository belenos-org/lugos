// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/check-deps.ts — exits 1 and lists every violation (FR-8).
import { readFileSync } from 'node:fs'
import { checkGraph, type Graph, scanWorkspace } from './lib/deps.ts'

const graph = JSON.parse(readFileSync('dependency-graph.json', 'utf8')) as Graph
const packages = await scanWorkspace('.')
const violations = checkGraph(graph, packages)

for (const { package: name, reason } of violations) console.error(`deps: ${name}: ${reason}`)
console.log(`deps: ${packages.length} package(s) checked, ${violations.length} violation(s)`)
process.exitCode = violations.length === 0 ? 0 : 1
