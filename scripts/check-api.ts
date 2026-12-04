// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/check-api.ts [--update] [--python] — fails naming each package whose emitted
// declarations differ from api/<package>.d.ts (FR-D1). Build first. `--update` rewrites them.
// `--python` checks the Python packages against api/python/<package>.pyi instead (FR-LANG16), in
// the uv image, where pyright finds python/.venv (`scripts/ci-local.sh py-check`).
import { checkApi } from './lib/api.ts'
import { checkPythonApi } from './lib/api-python.ts'

const update = process.argv.includes('--update')
const differences = process.argv.includes('--python')
  ? await checkPythonApi(process.cwd(), { update })
  : await checkApi(process.cwd(), { update })

for (const difference of differences)
  console.error(`api: ${difference.package}: ${difference.reason}`)
console.log(`api: ${differences.length} package(s) differ${update ? ' after --update' : ''}`)
process.exitCode = differences.length === 0 ? 0 : 1
