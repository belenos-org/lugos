// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/check-python.ts — the py-check rules over python/ (FR-LANG14, ADR 0018,
// section 8): ruff format and lint, the banned constructs, pyright strict and pyright
// --verifytypes per package. Exits 1 and lists every violation. Runs in the uv 3.11 image, after
// `scripts/ci-local.sh install` (python/.venv, node_modules/pyright).
import { checkPython } from './lib/python-check.ts'

const violations = await checkPython(process.cwd())
for (const { path, reason } of violations) console.error(`py-check: ${path}: ${reason}`)
console.log(`py-check: ${violations.length} violation(s)`)
process.exitCode = violations.length === 0 ? 0 : 1
