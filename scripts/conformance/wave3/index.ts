// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The wave-3 fixtures (ADR 0021, section 3; FR-PRT4), as the reference generates them: sealed,
// lenient and tampered envelopes (`governance/envelopes.json`), the audit lines of scripted runs,
// desk sessions and store lifecycles (`governance/audit/`), an excerpt of the NIST CAVP
// AES-256-GCM vectors (`governance/aes-256-gcm-cavp.json` and its licence file), the default
// cache keys of scripted runs (`models/cache-keys.json`), and prepared requests before and after
// compaction and redaction (`context/`). Each file names the pin; JSON texts that a port compares
// byte for byte are kept as strings, in the reference's own field order.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { auditFiles } from './audit.ts'
import { cavpFiles } from './cavp.ts'
import { compactionFile, redactionFile } from './context.ts'
import { cacheKeysFile } from './digests.ts'
import { type EnvelopeFile, envelopeFixture, envelopeProblems } from './envelopes.ts'

export type { EnvelopeFile, EnvelopePlace } from './envelopes.ts'
export { envelopeFixture } from './envelopes.ts'

/** Pretty JSON, as `fixtures.ts` writes its files. */
const jsonFile = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`

const FIXTURES = 'conformance/fixtures'
const ENVELOPES = `${FIXTURES}/governance/envelopes.json`

/** Every wave-3 fixture file, by path relative to the repository root. */
export async function wave3Fixtures(repository: string, pin: string): Promise<Map<string, string>> {
  const files = new Map<string, string>()
  files.set(`${FIXTURES}/context/compaction.json`, jsonFile(await compactionFile(pin)))
  files.set(`${FIXTURES}/context/redaction.json`, jsonFile(await redactionFile(pin)))
  for (const [name, text] of await cavpFiles(repository, pin)) {
    files.set(`${FIXTURES}/governance/${name}`, text)
  }
  for (const [name, fixture] of await auditFiles(pin)) {
    files.set(`${FIXTURES}/governance/audit/${name}`, jsonFile(fixture))
  }
  files.set(ENVELOPES, jsonFile(await envelopeFixture({ pin })))
  files.set(`${FIXTURES}/models/cache-keys.json`, jsonFile(await cacheKeysFile(pin)))
  return files
}

/**
 * The problems of the wave-3 files on disk that a byte comparison does not explain: each
 * envelope of `governance/envelopes.json` is opened, or refused, through the reference's own
 * `encrypted` (ADR 0021, section 3). A missing or unreadable file is left to the comparison.
 */
export async function wave3Problems(repository: string): Promise<string[]> {
  const text = await readFile(join(repository, ENVELOPES), 'utf8').catch(() => undefined)
  if (text === undefined) return []
  let file: EnvelopeFile
  try {
    file = JSON.parse(text)
  } catch {
    return [`${ENVELOPES}: not JSON`]
  }
  const problems = await envelopeProblems(file).catch((error: unknown) => [
    `the fixture cannot be checked: ${error instanceof Error ? error.message : String(error)}`,
  ])
  return problems.map((problem) => `${ENVELOPES}: ${problem}`)
}
