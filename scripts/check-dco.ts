// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: git log --no-merges --format='%H%x00%B%x1e' | bun scripts/check-dco.ts
// The slim images contain no git, so git runs on the host and pipes its output here.
import { readFileSync } from 'node:fs'
import { checkSignOff, parseGitLog } from './lib/dco.ts'

const commits = parseGitLog(readFileSync(0, 'utf8'))
const violations = checkSignOff(commits)

for (const { hash, reason } of violations) console.error(`dco: ${hash}: ${reason}`)
console.log(`dco: ${commits.length} commit(s) checked, ${violations.length} violation(s)`)
process.exitCode = commits.length > 0 && violations.length === 0 ? 0 : 1
