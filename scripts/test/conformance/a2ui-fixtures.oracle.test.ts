// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-PRO4: the A2UI fixtures on disk, judged by the official A2UI agent SDK, as FR-UI1 and FR-UI2
// judge the reference's own payloads: it accepts every payload the reference accepts in
// `a2ui/payloads.json` and `a2ui/identifiers.json`, and refuses every protocol-rule case the
// reference refuses. The oracle defines globals on import, so it lives only in *.oracle.test.ts
// files (ADR 0006, section 2; `scripts/lib/deps.ts`).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Catalog as OracleCatalog, validatePayload } from '@a2ui/agent'
import { describe, expect, it } from 'vitest'
import { referenceFile } from '../../lib/layout.ts'

const root = join(import.meta.dirname, '../../..')
const read = (path: string) => JSON.parse(readFileSync(referenceFile(root, path), 'utf8'))

/** The oracle's verdict: undefined when it accepts, else the message of what it threw. */
function verdict(catalog: Record<string, unknown>, payload: unknown): string | undefined {
  try {
    validatePayload([OracleCatalog.fromJson(catalog)], payload)
    return undefined
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

type Case = { name?: string; rule?: string; id?: string; payload: unknown; errors: unknown[] }

describe('FR-PRO4 the A2UI fixtures against the official oracle', () => {
  it('FR-PRO4: given the A2UI fixtures written by the reference, when the official A2UI agent SDK validates each payload against the fixture’s catalogue, then it accepts every payload the reference accepts, identifiers included, and refuses every protocol-rule case', () => {
    const payloads = read('conformance/fixtures/a2ui/payloads.json')
    const identifiers = read('conformance/fixtures/a2ui/identifiers.json')
    const accepted: Case[] = [
      ...payloads.valid,
      ...identifiers.cases.filter((each: Case) => each.errors.length === 0),
    ]
    expect(accepted.length).toBeGreaterThan(payloads.valid.length)
    for (const each of accepted) {
      const name = each.name ?? JSON.stringify(each.id)
      expect({ name, oracle: verdict(payloads.catalog, each.payload) }).toEqual({
        name,
        oracle: undefined,
      })
    }
    const protocol = payloads.planted.filter((each: Case & { protocol: boolean }) => each.protocol)
    expect(protocol.length).toBeGreaterThan(0)
    for (const each of protocol) {
      expect(each.errors.length, each.rule).toBeGreaterThan(0)
      const rejected = verdict(payloads.catalog, each.payload) !== undefined
      expect({ rule: each.rule, rejected }).toEqual({ rule: each.rule, rejected: true })
    }
  })
})
