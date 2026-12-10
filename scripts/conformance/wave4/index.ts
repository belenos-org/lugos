// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The wave-4 fixtures (ADR 0024, section 7; FR-PRO4), as the reference generates them, under
// `conformance/fixtures/{a2ui,ag-ui,mcp,a2a}/`. Each file names the pin. The generator reads the
// reference's test-support modules for the official servers' glue and the vendored official
// fixtures (ADR 0024 §7), and the data vendored under `conformance/a2ui/` and `conformance/ag-ui/`.
import { a2aFixtures } from './a2a.ts'
import { a2uiFixtures, a2uiProblems } from './a2ui.ts'
import { aguiFixtures } from './ag-ui.ts'
import { mcpFixtures, mcpProblems } from './mcp.ts'
import { runFixtureFiles } from './runs.ts'

/** Pretty JSON, as `fixtures.ts` writes its files. */
const jsonFile = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`

/** Every wave-4 fixture file, by path relative to the repository root. */
export async function wave4Fixtures(repository: string, pin: string): Promise<Map<string, string>> {
  const files = new Map<string, string>()
  for (const [path, value] of await a2uiFixtures(repository, pin)) files.set(path, jsonFile(value))
  for (const [path, value] of await aguiFixtures(repository, pin)) files.set(path, jsonFile(value))
  for (const [path, value] of await mcpFixtures(pin)) files.set(path, jsonFile(value))
  for (const [path, value] of await a2aFixtures(pin)) files.set(path, jsonFile(value))
  for (const [path, text] of await runFixtureFiles(pin)) files.set(path, text)
  return files
}

/**
 * The problems of the wave-4 files on disk that a byte comparison does not explain, each naming
 * its file: A2UI errors judged again by `checkMessages`, and each vector by the official suite's
 * verdict. A missing file is left to the comparison.
 */
export async function wave4Problems(repository: string): Promise<string[]> {
  return [...(await a2uiProblems(repository)), ...(await mcpProblems(repository))]
}
