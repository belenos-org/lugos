// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/py-test.ts [--coverage] [--env <folder under python/>] — runs each Python
// package's unittest suite with that environment's interpreter (python/.venv by default), and with
// --coverage checks the thresholds of the covered packages (ADR 0018, section 8). Exits 1 on any
// failure. `scripts/ci-local.sh py-test` and `py-test-latest` run it with no network.
import { runPythonTests } from './lib/python-test.ts'

const args = process.argv.slice(2)
const index = args.indexOf('--env')
const environment = index === -1 ? '.venv' : (args[index + 1] ?? '.venv')
const { packages, failures } = await runPythonTests(process.cwd(), {
  environment,
  coverage: args.includes('--coverage'),
})

for (const failure of failures) console.error(`py-test: ${failure}`)
console.log(
  `py-test: ${packages.length} Python package(s) in python/${environment}, ${failures.length} failure(s)`,
)
process.exitCode = failures.length === 0 ? 0 : 1
