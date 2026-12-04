// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/py-pack.ts <label> — FR-LANG17 (ADR 0018, section 8): builds the Python
// wheels offline, inspects them, installs them into a fresh virtual environment with the image's
// interpreter and runs the usage tests against them. `scripts/ci-local.sh py-pack` runs it in the
// uv 3.11 and 3.14 images, with no network. Exits 1 on any failure.
import { runPyPack } from './lib/py-pack.ts'

const label = process.argv[2] ?? 'python'
const failures = await runPyPack(process.cwd(), 'python3', label)
for (const failure of failures) console.error(`py-pack: ${failure}`)
console.log(`py-pack: ${failures.length} failure(s) (${label})`)
process.exitCode = failures.length === 0 ? 0 : 1
