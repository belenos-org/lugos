// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The evidence of M16 (ADR 0020). FR-FU17: the pin move of T12. The pin names the window's last
// commit, its record holds the hashes and `meta` of that commit (the `pin` stage of
// `scripts/ci-local.sh` checks them against git), the window is empty, no covered file differs
// from the pin, and the event fixtures hold the two scenarios of S1, which the Python and Rust
// implementations replay. This file is new after the pin, so the record does not cover it; T13
// adds FR-FU18.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { REPOSITORY } from '../lib/layout.ts'
import { runParityCheck } from '../lib/parity.ts'
import {
  checkPinAgreement,
  checkReference,
  readPin,
  readPinRecord,
  readWindow,
} from '../lib/pin.ts'

const read = (path: string) => readFileSync(join(REPOSITORY, path), 'utf8')

/** The two event fixtures FR-FU17 adds, with the reference test file each reproduces. */
const SCENARIOS = {
  'interrupt-order/two-requests-in-one-batch.jsonl':
    'packages/core/test/unit/interrupt-order.test.ts',
  'unsaved-usage/failed-settle-save.jsonl': 'packages/core/test/unit/unsaved-usage.test.ts',
} as const

/** The reference test files that entered the spec suite with the pin move. */
const NEW_FILES = [
  'packages/core/test/unit/failed-save-usage.test.ts',
  'packages/core/test/unit/interrupt-order.test.ts',
  'packages/core/test/unit/unsaved-usage.test.ts',
  'packages/otel/test/acceptance/evaluation-redact.test.ts',
  'packages/rag/test/usage/check-a-listable-vector-store-with-the-contract.test.ts',
  'packages/testing/test/contracts/listable-vector-port-cases.test.ts',
  'packages/testing/test/usage/list-the-documents-of-a-memory-vector-port.test.ts',
]

type Line = Record<string, unknown>
const lines = (fixture: string): Line[] =>
  read(`conformance/fixtures/events/${fixture}`)
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line) as Line)

describe('M16 evidence', () => {
  it('FR-FU17: given the pin move after the window last commit X, when the evidence test runs, then conformance/pin.json and PIN name X, its record holds the hashes and meta of X, the window lists no file and no covered file differs from X, the spec suite holds the reference test files of M16, each ported in both parity maps or carrying a ts-only or divergence gap, and the event fixtures hold a batch with two approval requests, exact under every completion order, and a save that fails while usage is held, which the Python and Rust implementations replay', async () => {
    const pin = readPin(REPOSITORY)
    const record = readPinRecord(REPOSITORY, pin)
    expect(record.commit).toBe(pin)
    expect(Object.keys(record.files).length).toBeGreaterThan(700)
    expect(record.meta.coreLines).toBe(record.meta.sizes.core?.[0])
    expect(checkPinAgreement(REPOSITORY)).toEqual([])
    expect(readWindow(REPOSITORY)).toEqual({})
    expect(await checkReference(REPOSITORY)).toEqual([])

    const suite: { pin: string; files: { path: string }[] } = JSON.parse(
      read('conformance/spec-suite.json'),
    )
    expect(suite.pin).toBe(pin)
    const paths = suite.files.map((file) => file.path)
    for (const file of NEW_FILES) expect(paths, file).toContain(file)
    for (const language of ['python', 'rust']) {
      const map = read(`conformance/parity/${language}.md`)
      for (const file of NEW_FILES) expect(map, `${language}: ${file}`).toContain(`| \`${file}\``)
    }
    const parity = await runParityCheck(REPOSITORY)
    expect(parity.err).toEqual([])
    expect(parity.exitCode).toBe(0)

    // The two scenarios: exact, named after their reference entries, at the pin.
    for (const [fixture, source] of Object.entries(SCENARIOS)) {
      const [header, ...events] = lines(fixture)
      expect(header, fixture).toMatchObject({ pin, source, order: 'exact', driver: 'code' })
      const titles = suite.files.find((file) => file.path === source) as
        | { entries: { title?: string }[] }
        | undefined
      expect(titles?.entries.map((entry) => entry.title)).toContain(header?.title)
      expect(events.length, fixture).toBeGreaterThan(0)
    }
    const [, ...batch] = lines('interrupt-order/two-requests-in-one-batch.jsonl')
    const asked = batch
      .filter((line) => line.type === 'interrupt')
      .map((line) => {
        const request = line.request as { call: { callId: string }; requestId: string }
        return [request.call.callId, request.requestId]
      })
    expect(asked).toEqual([
      ['c0', 'id-3'],
      ['c2', 'id-4'],
    ])
    const [, ...unsaved] = lines('unsaved-usage/failed-settle-save.jsonl')
    expect(unsaved.map((line) => line.type ?? Object.keys(line)[0])).toEqual([
      'run.started',
      'step.started',
      'usage',
      'tool.call',
      'usage',
      'run.error',
      'result',
    ])
    expect((unsaved[5]?.error as { code?: string } | undefined)?.code).toBe('run_store_failed')

    // The implementations replay both fixtures.
    const python = read('python/testing/tests/support/core_scenarios.py')
    for (const fixture of Object.keys(SCENARIOS)) expect(python, fixture).toContain(`"${fixture}"`)
    expect(read('rust/core/tests/unit_interrupt_order.rs')).toContain(
      'conformance/fixtures/events/interrupt-order/two-requests-in-one-batch.jsonl',
    )
    expect(read('rust/core/tests/unit_unsaved_usage.rs')).toContain(
      'conformance/fixtures/events/unsaved-usage/failed-settle-save.jsonl',
    )
  })
})
