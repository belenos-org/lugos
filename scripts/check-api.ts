// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/check-api.ts [--update] — fails naming each package whose emitted
// declarations differ from api/<package>.d.ts (FR-D1). Build first. `--update` rewrites them.
import { checkApi } from './lib/api.ts'

const update = process.argv.includes('--update')
const differences = await checkApi(process.cwd(), { update })

for (const difference of differences)
  console.error(`api: ${difference.package}: ${difference.reason}`)
console.log(`api: ${differences.length} package(s) differ${update ? ' after --update' : ''}`)
process.exitCode = differences.length === 0 ? 0 : 1
