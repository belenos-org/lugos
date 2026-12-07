// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-ACF1: the vendored fixture of the A2A client tests (ACTS, draft) and client requirements
// (TCK) that M7 ports offline (ADR 0011, section 11) lists the applicable ones, each with the
// criterion whose test ports it and the adaptations lugos makes, and the one that does not
// apply, with its reason.
import { describe, expect, it } from 'vitest'
import { ADAPTATIONS, type Adaptation, applicable, ENTRIES, SOURCES, served } from './fixture.ts'

/** The applicable entries and the criteria of the M7 specification that port them. */
const PORTED = {
  'CLIENT-PARSE-001': 'FR-ACF2',
  'CLIENT-PARSE-002': 'FR-ACF2',
  'CLIENT-PARSE-003': 'FR-ACF2',
  'CLIENT-PARSE-004': 'FR-ACF2',
  'CLIENT-PARSE-005': 'FR-ACF2',
  'CLIENT-PARSE-006': 'FR-ACF2',
  'CLIENT-CAP-001': 'FR-ACF3',
  'CORE-MULTI-001': 'FR-A2A8',
  'VER-CLIENT-001': 'FR-ACF3',
  'VER-CLIENT-002': 'FR-ACF3',
  'CARD-CLIENT-001': 'FR-ACF3',
}

/** The adaptations each entry needs (ADR 0011, section 11); every other entry needs none. */
const ADAPTED: Readonly<Record<string, readonly Adaptation[]>> = {
  'CLIENT-PARSE-001': ['jsonRpcId'],
  'CLIENT-PARSE-002': ['jsonRpcId'],
  'CLIENT-PARSE-003': ['jsonRpcId', 'getTaskAsSendMessage', 'wrapTask'],
  'CLIENT-PARSE-004': ['jsonRpcId', 'getTaskAsSendMessage'],
  'CLIENT-PARSE-005': ['jsonRpcId'],
  'CLIENT-PARSE-006': ['jsonRpcId', 'getTaskAsSendMessage', 'wrapTask'],
  'VER-CLIENT-002': ['servedPatchVersion'],
}

describe('the A2A conformance fixture', () => {
  it('FR-ACF1: given a vendored fixture of the A2A client tests and requirements, with their sources (ACTS, draft, a2aproject/a2a-itk at 604239c697, scenarios/acts/client-parsing.acts.yaml, mirrored from the open pull requests #1882 and #2227 of a2aproject/A2A; the TCK, a2aproject/a2a-tck at 5e6f37c2d3, tck/requirements/versioning.py and agent_card.py), when the fixture is read, then it lists CLIENT-PARSE-001 to -006, CLIENT-CAP-001, CORE-MULTI-001, VER-CLIENT-001, VER-CLIENT-002 and CARD-CLIENT-001 as applicable, each marked draft or released and with the criterion whose test ports it, CLIENT-AUTH-001 as not applicable with its reason, and each adaptation named on its entry', () => {
    expect(SOURCES.acts).toMatchObject({
      repository: 'a2aproject/a2a-itk',
      commit: '604239c697',
      clientParsing: 'scenarios/acts/client-parsing.acts.yaml',
      multiTurn: 'scenarios/acts/multi-turn.acts.yaml',
      status: 'draft',
    })
    expect(SOURCES.acts.mirrorOf).toContain('#1882')
    expect(SOURCES.acts.mirrorOf).toContain('#2227')
    expect(SOURCES.tck).toMatchObject({
      repository: 'a2aproject/a2a-tck',
      commit: '5e6f37c2d3',
      versioning: 'tck/requirements/versioning.py',
      agentCard: 'tck/requirements/agent_card.py',
      status: 'released',
    })

    const ids = ENTRIES.map((entry) => entry.id)
    expect(new Set(ids).size).toBe(ids.length)
    const ported = ENTRIES.flatMap((entry) => (entry.applicable ? [entry] : []))
    expect(Object.fromEntries(ported.map((entry) => [entry.id, entry.criterion]))).toEqual(PORTED)
    for (const entry of ENTRIES) {
      const fromActs = entry.at.file.startsWith('scenarios/acts/')
      expect(entry.status, entry.id).toBe(fromActs ? 'draft' : 'released')
      expect(entry.title, entry.id).not.toBe('')
      expect(Number.isInteger(entry.at.line) && entry.at.line > 0, entry.id).toBe(true)
    }

    const skipped = ENTRIES.flatMap((entry) => (entry.applicable ? [] : [entry]))
    expect(skipped.map((entry) => entry.id)).toEqual(['CLIENT-AUTH-001'])
    expect(skipped[0]?.reason).toContain('no extended card')

    for (const entry of ported) {
      expect(entry.adaptations, entry.id).toEqual(ADAPTED[entry.id] ?? [])
      for (const adaptation of entry.adaptations) expect(ADAPTATIONS[adaptation]).not.toBe('')
      if (entry.id.startsWith('CLIENT-PARSE-')) {
        expect(entry.payload?.id, entry.id).toBe(`req-${entry.id.slice(-3)}`)
      } else {
        expect(entry.payload, entry.id).toBeUndefined()
        expect(entry.how, entry.id).not.toBe('')
      }
    }

    const wrapped = served(applicable('CLIENT-PARSE-003'))
    expect(wrapped.result).toEqual({ task: applicable('CLIENT-PARSE-003').payload?.result })
    expect(served(applicable('CLIENT-PARSE-001'))).toBe(applicable('CLIENT-PARSE-001').payload)
  })
})
