// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/check-rust.ts — the rs-check rules over rust/ (FR-LANG19, FR-LANG26,
// FR-LANG37; ADR 0018, section 8): rustfmt, Clippy with the disallowed network types, the rules
// outside tests, the doctests, and the `cargo metadata` the licence check reads. Exits 1 and lists
// every violation. Runs in the MSRV image, after `scripts/ci-local.sh install`.
import { checkRust } from './lib/rust-check.ts'

const { skipped, violations } = await checkRust(process.cwd())
for (const { path, reason } of violations) console.error(`rs-check: ${path}: ${reason}`)
console.log(
  skipped
    ? 'rs-check: no Rust workspace yet (rust/Cargo.toml): nothing to check'
    : `rs-check: ${violations.length} violation(s)`,
)
process.exitCode = violations.length === 0 ? 0 : 1
