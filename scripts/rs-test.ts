// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/rs-test.ts [--coverage] — runs the Rust workspace's tests offline with the
// toolchain of the image (ADR 0018, section 8), and with --coverage checks the thresholds of the
// covered crates. Exits 1 on any failure. `scripts/ci-local.sh rs-test` runs it in the MSRV
// image with coverage, `rs-test-latest` in the stable image without, both with no network.
import { runRustTests } from './lib/rust-test.ts'

const { crates, failures, skipped } = await runRustTests(process.cwd(), {
  coverage: process.argv.includes('--coverage'),
})

for (const failure of failures) console.error(`rs-test: ${failure}`)
console.log(
  skipped
    ? 'rs-test: no Rust workspace yet (rust/Cargo.toml): nothing to run'
    : `rs-test: ${crates.length} Rust crate(s), ${failures.length} failure(s)`,
)
process.exitCode = failures.length === 0 ? 0 : 1
