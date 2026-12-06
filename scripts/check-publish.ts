// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/check-publish.ts — fails naming each workflow line, package.json script,
// shell line or spawn that would publish (FR-RL1, ADR 0013, section 7). Only the maintainer
// publishes, from his machine.

import { referenceLayout } from './lib/layout.ts'
import { findPublishInvocations } from './lib/publish.ts'

const found = await findPublishInvocations(referenceLayout(process.cwd()))
for (const { file, line, command } of found) {
  console.error(`no-publish: ${file}:${line}: invokes a publication: ${command}`)
}
console.log(`no-publish: ${found.length} invocation(s)`)
process.exitCode = found.length === 0 ? 0 : 1
