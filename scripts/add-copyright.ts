// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/add-copyright.ts [root] — adds the SPDX-FileCopyrightText line above the
// licence line of every source file check-spdx inspects; idempotent, prints the changed paths.
import { copyrightTree } from './lib/spdx.ts'

const changed = await copyrightTree(process.argv[2] ?? '.')

for (const path of changed) console.log(`copyright: ${path}`)
console.log(`copyright: ${changed.length} file(s) changed`)
