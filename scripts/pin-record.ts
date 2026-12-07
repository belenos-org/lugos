// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The pin record against git (ADR 0020 §1). The slim images have no git, so git runs on the host
// and pipes `git cat-file --batch` here, as the `dco` stage pipes `git log`:
//   bun scripts/pin-record.ts requests | git cat-file --batch | bun scripts/pin-record.ts verify
// checks the record of the pin `conformance/pin.json` names against the blobs of that commit, and
//   bun scripts/pin-record.ts requests <commit> | git cat-file --batch |
//     bun scripts/pin-record.ts capture <commit>
// writes the record of <commit> for the files the working tree covers, every hash and the `meta`
// read from the blobs of <commit>, never from the working tree (`scripts/ci-local.sh pin` runs
// both in the Bun image).
import { readFileSync, writeFileSync } from 'node:fs'
import { REPOSITORY, referenceFile } from './lib/layout.ts'
import { coveredIdentities, readPin, readPinRecord, recordPath } from './lib/pin.ts'
import { captureRecord, requestsFor, verifyRecord } from './lib/pin-record.ts'

const [command, commit] = process.argv.slice(2)

if (command === 'requests') {
  const identities =
    commit === undefined
      ? Object.keys(readPinRecord(REPOSITORY, readPin(REPOSITORY)).files)
      : coveredIdentities(REPOSITORY)
  console.log(requestsFor(commit ?? readPin(REPOSITORY), identities).join('\n'))
} else if (command === 'verify') {
  const pin = readPin(REPOSITORY)
  const record = readPinRecord(REPOSITORY, pin)
  const problems = verifyRecord(record, readFileSync(0))
  for (const problem of problems) console.error(`pin: ${problem}`)
  console.log(
    `pin: ${Object.keys(record.files).length} file(s) of ${recordPath(pin)} checked against ${pin}, ${problems.length} problem(s)`,
  )
  process.exitCode = problems.length === 0 ? 0 : 1
} else if (command === 'capture' && commit !== undefined) {
  const record = captureRecord(commit, coveredIdentities(REPOSITORY), readFileSync(0))
  const content = {
    $comment: `The SHA-256 at ${commit} of every covered file and its meta, captured from git by scripts/pin-record.ts (ADR 0020 §1).`,
    ...record,
  }
  writeFileSync(
    referenceFile(REPOSITORY, recordPath(commit)),
    `${JSON.stringify(content, null, 2)}\n`,
  )
  console.log(`pin: wrote ${recordPath(commit)} (${Object.keys(record.files).length} files)`)
} else {
  console.error('usage: bun scripts/pin-record.ts requests [<commit>] | verify | capture <commit>')
  process.exitCode = 2
}
