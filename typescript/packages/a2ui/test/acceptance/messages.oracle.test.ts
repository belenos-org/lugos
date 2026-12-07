// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-UI1 and FR-UI2: checkMessages and the A2UI oracle judge the same payloads against the same
// closed catalogue written for lugos. The oracle defines globals on import, so it lives only in
// *.oracle.test.ts files (ADR 0006, section 2).
import { Catalog as OracleCatalog, validatePayload } from '@a2ui/agent'
import { describe, expect, it } from 'vitest'
import { checkMessages, readCatalog } from '../../src/index.ts'
import { catalogDocument, plantedPayloads, validPayloads } from '../support/catalog.ts'

const catalog = readCatalog(catalogDocument())
const oracle = OracleCatalog.fromJson(catalogDocument())

/** The oracle's verdict: undefined when it accepts, else the message of what it threw. */
function oracleVerdict(payload: unknown): string | undefined {
  try {
    validatePayload([oracle], payload)
    return undefined
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

describe('A2UI messages against a closed catalogue', () => {
  it('FR-UI1: given a closed catalogue written for lugos and valid payloads using every supported common type, @accessibility and @metadata.extensions, when checkMessages and the oracle check each payload, then checkMessages returns [] and the oracle accepts every payload', () => {
    for (const { name, payload } of validPayloads()) {
      expect({ name, errors: checkMessages(catalog, payload) }).toEqual({ name, errors: [] })
      expect({ name, oracle: oracleVerdict(payload) }).toEqual({ name, oracle: undefined })
    }
  })

  it('FR-UI2: given one planted payload per rule, each breaking exactly that rule, when checkMessages checks each and the oracle checks the protocol-rule cases, then checkMessages returns an error with the expected code and a path to the faulty place, and the oracle rejects every protocol-rule case', () => {
    const planted = plantedPayloads()
    expect(planted).toHaveLength(21)
    for (const { rule, protocol, code, path, payload } of planted) {
      const errors = checkMessages(catalog, payload)
      expect({ rule, first: errors[0]?.path, codes: errors.map((error) => error.code) }).toEqual({
        rule,
        first: path,
        codes: errors.map(() => code),
      })
      expect(errors.length).toBeGreaterThan(0)
      const rejected = oracleVerdict(payload) !== undefined
      if (protocol) expect({ rule, rejected }).toEqual({ rule, rejected: true })
    }
  })
})
