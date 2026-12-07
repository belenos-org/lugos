// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/check-api.ts [--update] [--python | --rust] — fails naming each package whose emitted
// declarations differ from typescript/api/<package>.d.ts (FR-D1). Build first. `--update` rewrites them.
// `--python` checks the Python packages against python/api/<package>.pyi instead (FR-LANG16), in
// the uv image, where pyright finds python/.venv (`scripts/ci-local.sh py-check`).
// With `--rust` (FR-LANG28), it compares each Rust crate's API, from its rustdoc JSON, with
// rust/api/<folder>.txt instead; it needs the Rust toolchain, so `rs-check` runs it in the MSRV image.
import { checkApi } from './lib/api.ts'
import { checkPythonApi } from './lib/api-python.ts'
import { checkRustApi } from './lib/api-rust.ts'
import { referenceLayout } from './lib/layout.ts'

const update = process.argv.includes('--update')
if (process.argv.includes('--rust')) {
  const differences = await checkRustApi(process.cwd(), { update })
  for (const { crate, snapshot, reason } of differences)
    console.error(`api: ${crate}: ${snapshot} ${reason}`)
  console.log(`api: ${differences.length} Rust crate(s) differ${update ? ' after --update' : ''}`)
  process.exitCode = differences.length === 0 ? 0 : 1
} else {
  const differences = process.argv.includes('--python')
    ? await checkPythonApi(process.cwd(), { update })
    : await checkApi(referenceLayout(process.cwd()), { update })
  for (const difference of differences)
    console.error(`api: ${difference.package}: ${difference.reason}`)
  console.log(`api: ${differences.length} package(s) differ${update ? ' after --update' : ''}`)
  process.exitCode = differences.length === 0 ? 0 : 1
}
