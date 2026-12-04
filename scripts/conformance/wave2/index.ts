// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The wave-2 fixtures (ADR 0018, section 13; FR-LANG30), as the reference generates them: the
// memory approval store's JSON form along a desk's steps (`hitl/steps/`), `RunStatus`
// (`hitl/run-status.json`, outside `wire/`, whose files the wave-1 tests list as the core's),
// `hashEmbedder` vectors and retrieval results (`rag/`), golden-set datasets and reports
// (`evals/`), and the span trees and metric records of traced runs (`otel/`).
import { evalsFixtures } from './evals.ts'
import { hitlFixtures, hitlWire } from './hitl.ts'
import { otelFixtures } from './otel.ts'
import { hashEmbedderFile, retrievalFile } from './rag.ts'

/** Pretty JSON, as `fixtures.ts` writes its files. */
const jsonFile = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`

/**
 * The wave-2 wire types the absent-or-null scan reads, by snapshot: the JSON forms of
 * `packages/hitl/src` (ADR 0018, section 3).
 */
export const WAVE2_WIRE_TYPES: Readonly<Record<string, readonly string[]>> = {
  'hitl.d.ts': [
    'A2aTaskState',
    'AnswerInput',
    'McpTaskStatus',
    'MemoryApprovalStoreJSON',
    'RecordOptions',
    'RunStatus',
  ],
}

/** The fields of the wave-2 wire types where absent and `null` differ on the wire. */
export const WAVE2_ABSENT_OR_NULL: readonly string[] = ['RunStatus[finished].output']

/** Every wave-2 fixture file, by path relative to the repository root. */
export async function wave2Fixtures(): Promise<Map<string, string>> {
  const files = new Map<string, string>()
  files.set('conformance/fixtures/hitl/run-status.json', jsonFile(await hitlWire()))
  for (const [name, fixture] of await hitlFixtures()) {
    files.set(`conformance/fixtures/hitl/steps/${name}`, jsonFile(fixture))
  }
  files.set('conformance/fixtures/rag/hash-embedder.json', jsonFile(await hashEmbedderFile()))
  files.set('conformance/fixtures/rag/retrieval.json', jsonFile(await retrievalFile()))
  for (const [path, text] of await evalsFixtures()) {
    files.set(`conformance/fixtures/evals/${path}`, text)
  }
  for (const [name, fixture] of await otelFixtures()) {
    files.set(`conformance/fixtures/otel/${name}`, jsonFile(fixture))
  }
  return files
}
