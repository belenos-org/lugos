// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Opens the default stores of each application named, in this process's environment, and keeps a
// run in them; prints 'kept' or the error, one per application (FR-STO6).
import { openStores } from '../../src/index.ts'
import { runOf } from './records.ts'

const said: string[] = []
for (const app of JSON.parse(process.argv[2] ?? '[]')) {
  try {
    await openStores({ app }).runs.create(runOf('run-1'))
    said.push('kept')
  } catch (error) {
    said.push(String(error))
  }
}
console.log(JSON.stringify(said))
