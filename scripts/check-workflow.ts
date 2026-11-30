// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/check-workflow.ts — checks .github/workflows/*.yml and the image pins
// of scripts/ci-local.sh (FR-9).
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkImagePins, checkWorkflow } from './lib/workflow.ts'

const directory = '.github/workflows'
const workflows = readdirSync(directory).filter((name) => /\.ya?ml$/.test(name))
const problems = [
  ...(workflows.length === 0 ? [`${directory}: no workflow found`] : []),
  ...workflows.flatMap((name) =>
    checkWorkflow(readFileSync(join(directory, name), 'utf8')).map((p) => `${name}: ${p}`),
  ),
  ...checkImagePins(readFileSync('scripts/ci-local.sh', 'utf8')).map((p) => `ci-local.sh: ${p}`),
]

for (const problem of problems) console.error(`workflow: ${problem}`)
console.log(`workflow: ${workflows.length} workflow(s) checked, ${problems.length} problem(s)`)
process.exitCode = problems.length === 0 ? 0 : 1
