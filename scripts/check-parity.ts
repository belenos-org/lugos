// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Checks the parity map of each language implementation against the spec suite and the
// implementation's tests (ADR 0018, section 4).
import { runParityCheck } from './lib/parity.ts'

const { exitCode, out, err } = await runParityCheck(process.argv[2] ?? '.')
for (const line of out) console.log(line)
for (const line of err) console.error(line)
process.exit(exitCode)
